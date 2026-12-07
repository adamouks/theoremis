mod chatgpt;
mod error;
mod lean;
mod providers;
mod references;
mod settings;
mod storage;
mod usage;

use std::collections::HashMap;
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::Manager;
use tauri::ipc::Channel;
use tokio_util::sync::CancellationToken;

use chatgpt::{ChatGpt, Session};
use error::{AppError, AppResult};
use lean::check::CheckResult;
use lean::{Lean, LeanStatus, SetupEvent};
use providers::{ChatMessage, Provider, ProviderStatus, StreamEvent, ToolSpec, ollama};
use settings::{SettingsStore, SettingsUpdate, SettingsView};
use storage::{DocumentSummary, Project, Version, Workspace, WorkspaceStore};
use usage::{Allowance, UsageLedger, UsageRow, UsageStore};

struct AppState {
    settings: SettingsStore,
    workspace: WorkspaceStore,
    /// The workspace folder chosen in Settings, when it couldn't be found at launch (a sync
    /// service's folder not there yet): the app's own folder is used meanwhile.
    workspace_missing: Option<std::path::PathBuf>,
    /// The app's own workspace folder, used unless another is chosen.
    default_workspace: std::path::PathBuf,
    chatgpt: ChatGpt,
    lean: Lean,
    usage: UsageStore,
    http: reqwest::Client,
    /// Cancellation handles for replies that are still streaming, keyed by request id.
    streams: Mutex<HashMap<String, CancellationToken>>,
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct ChatOutcome {
    cancelled: bool,
}

#[tauri::command]
fn get_settings(state: tauri::State<'_, AppState>) -> SettingsView {
    state.settings.view()
}

#[tauri::command]
fn update_settings(
    state: tauri::State<'_, AppState>,
    update: SettingsUpdate,
) -> AppResult<SettingsView> {
    state.settings.update(update)
}

#[tauri::command]
async fn list_models(state: tauri::State<'_, AppState>) -> AppResult<Vec<ProviderStatus>> {
    let ollama_url = state.settings.ollama_base_url();
    let (ollama, chatgpt) = tokio::join!(
        ollama::list_models(&state.http, &ollama_url),
        state.chatgpt.provider_status(),
    );
    Ok(vec![ollama, chatgpt])
}

#[tauri::command]
async fn chatgpt_session(state: tauri::State<'_, AppState>) -> Result<Session, ()> {
    Ok(state.chatgpt.session().await)
}

/// Opens ChatGPT's sign-in page in the browser and waits for the person to finish there.
#[tauri::command]
async fn chatgpt_sign_in(
    app: tauri::AppHandle,
    state: tauri::State<'_, AppState>,
    fresh: bool,
) -> AppResult<Session> {
    use tauri_plugin_opener::OpenerExt;
    state
        .chatgpt
        .sign_in(fresh, |url| {
            app.opener().open_url(url, None::<&str>).map_err(|err| {
                AppError::msg(format!("Couldn't open your browser to sign in: {err}"))
            })
        })
        .await
}

#[tauri::command]
fn chatgpt_cancel_sign_in(state: tauri::State<'_, AppState>) -> bool {
    state.chatgpt.cancel_sign_in()
}

#[tauri::command]
async fn chatgpt_sign_out(state: tauri::State<'_, AppState>) -> AppResult<Session> {
    state.chatgpt.sign_out().await
}

// A Tauri command takes each argument by name from the frontend's payload.
#[allow(clippy::too_many_arguments)]
#[tauri::command]
async fn chat_stream(
    state: tauri::State<'_, AppState>,
    request_id: String,
    provider: Provider,
    model: String,
    messages: Vec<ChatMessage>,
    tools: Option<Vec<ToolSpec>>,
    effort: Option<String>,
    cache_key: Option<String>,
    on_event: Channel<StreamEvent>,
) -> AppResult<ChatOutcome> {
    let tools = tools.unwrap_or_default();
    let target = Target {
        provider,
        model,
        effort,
        cache_key,
    };
    let result = run_chat(&state, request_id, target, messages, &tools, &on_event).await;
    let _ = on_event.send(StreamEvent::Done);
    result
}

/// The model a reply comes from, how hard it is asked to think, and the prompt cache it shares.
struct Target {
    provider: Provider,
    model: String,
    effort: Option<String>,
    /// Requests sharing a prefix pass the same key, where the provider supports one (ChatGPT).
    cache_key: Option<String>,
}

async fn run_chat(
    state: &AppState,
    request_id: String,
    target: Target,
    messages: Vec<ChatMessage>,
    tools: &[ToolSpec],
    on_event: &Channel<StreamEvent>,
) -> AppResult<ChatOutcome> {
    if messages.is_empty() {
        return Err(AppError::msg("Nothing to send."));
    }
    let token = CancellationToken::new();
    state
        .streams
        .lock()
        .expect("streams lock poisoned")
        .insert(request_id.clone(), token.clone());

    let emit = |event: StreamEvent| {
        // The window may have gone away mid-stream; there's no one left to tell.
        let _ = on_event.send(event);
    };
    let Target {
        provider,
        model,
        effort,
        cache_key,
    } = target;
    let effort = effort.as_deref();
    let cache_key = cache_key.as_deref();
    let run = async {
        match provider {
            Provider::Ollama => {
                let url = state.settings.ollama_base_url();
                ollama::stream_chat(&state.http, &url, &model, effort, &messages, tools, emit).await
            }
            Provider::Chatgpt => {
                state
                    .chatgpt
                    .stream_chat(&model, effort, cache_key, &messages, tools, emit)
                    .await
            }
        }
    };
    // Dropping the request future closes the connection, which also stops generation server-side.
    let result = tokio::select! {
        result = run => result.map(|()| ChatOutcome { cancelled: false }),
        () = token.cancelled() => Ok(ChatOutcome { cancelled: true }),
    };

    state
        .streams
        .lock()
        .expect("streams lock poisoned")
        .remove(&request_id);
    result
}

/// Adds a batch of measured requests to the usage record, with the plan windows last reported.
#[tauri::command]
fn record_usage(
    state: tauri::State<'_, AppState>,
    rows: Vec<UsageRow>,
    allowance: Option<Allowance>,
) -> AppResult<()> {
    state.usage.record(rows, allowance)
}

#[tauri::command]
fn load_usage(state: tauri::State<'_, AppState>) -> UsageLedger {
    state.usage.ledger()
}

#[tauri::command]
fn clear_usage(state: tauri::State<'_, AppState>) -> AppResult<UsageLedger> {
    state.usage.clear()
}

#[tauri::command]
fn chat_cancel(state: tauri::State<'_, AppState>, request_id: String) -> bool {
    let token = state
        .streams
        .lock()
        .expect("streams lock poisoned")
        .remove(&request_id);
    token.map(|t| t.cancel()).is_some()
}

#[tauri::command]
fn lean_status(state: tauri::State<'_, AppState>) -> LeanStatus {
    state.lean.status()
}

/// Installs Lean and downloads Mathlib, reporting progress as it goes.
#[tauri::command]
async fn lean_setup(
    state: tauri::State<'_, AppState>,
    on_event: Channel<SetupEvent>,
) -> AppResult<LeanStatus> {
    state
        .lean
        .set_up(|event| {
            let _ = on_event.send(event);
        })
        .await
}

#[tauri::command]
fn lean_cancel_setup(state: tauri::State<'_, AppState>) -> bool {
    state.lean.cancel_setup()
}

#[tauri::command]
async fn lean_check(state: tauri::State<'_, AppState>, code: String) -> AppResult<CheckResult> {
    state.lean.check(&code).await
}

#[tauri::command]
async fn load_workspace(state: tauri::State<'_, AppState>) -> AppResult<Workspace> {
    state.workspace.load().await
}

#[tauri::command]
async fn save_projects(state: tauri::State<'_, AppState>, projects: Vec<Project>) -> AppResult<()> {
    state.workspace.save_projects(&projects).await
}

#[tauri::command]
async fn load_document(
    state: tauri::State<'_, AppState>,
    id: String,
) -> AppResult<serde_json::Value> {
    state.workspace.load_document(&id).await
}

/// Saves a document. Returns `None` without saving when its file changed since this app last
/// read or wrote it, on another computer or by a co-author: the frontend then keeps both.
#[tauri::command]
async fn save_document(
    state: tauri::State<'_, AppState>,
    document: serde_json::Value,
) -> AppResult<Option<DocumentSummary>> {
    state.workspace.save_document(&document).await
}

/// Of `ids`, the documents changed on disk since this app last read or wrote them.
#[tauri::command]
async fn changed_documents(
    state: tauri::State<'_, AppState>,
    ids: Vec<String>,
) -> AppResult<Vec<String>> {
    state.workspace.changed(&ids).await
}

#[tauri::command]
async fn list_assets(
    state: tauri::State<'_, AppState>,
    document: String,
) -> AppResult<Vec<String>> {
    state.workspace.assets(&document).await
}

#[tauri::command]
async fn copy_assets(state: tauri::State<'_, AppState>, from: String, to: String) -> AppResult<()> {
    state.workspace.copy_assets(&from, &to).await
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct WorkspaceFolder {
    path: String,
    /// A folder chosen in Settings, not the app's own.
    chosen: bool,
    /// The chosen folder, when it wasn't there at launch.
    missing: Option<String>,
}

#[tauri::command]
fn workspace_folder(state: tauri::State<'_, AppState>) -> WorkspaceFolder {
    WorkspaceFolder {
        path: state.workspace.dir().display().to_string(),
        chosen: state.workspace.dir() != state.default_workspace,
        missing: state
            .workspace_missing
            .as_ref()
            .map(|p| p.display().to_string()),
    }
}

/// Asks for a folder to keep the workspace in, e.g. one Dropbox, iCloud Drive or OneDrive
/// shares, copies the workspace there if asked (keeping whatever the folder already has), and
/// chooses it. Theoremis then restarts to use it. Returns the folder, or nothing if cancelled.
#[tauri::command]
async fn choose_workspace_folder(
    app: tauri::AppHandle,
    window: tauri::Window,
    state: tauri::State<'_, AppState>,
    copy: bool,
) -> AppResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let (tx, rx) = tokio::sync::oneshot::channel();
    app.dialog()
        .file()
        .set_parent(&window)
        .set_title("Keep the workspace in…")
        .pick_folder(move |folder| {
            let _ = tx.send(folder);
        });
    let Some(folder) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let folder = folder
        .into_path()
        .map_err(|_| AppError::msg("Theoremis can't use that folder."))?;
    // A folder of its own inside the one chosen, so the workspace's files stay together.
    let target = if folder.ends_with("Theoremis") {
        folder
    } else {
        folder.join("Theoremis")
    };
    if target == state.workspace.dir() {
        return Ok(Some(target.display().to_string()));
    }
    if copy {
        storage::copy_workspace(state.workspace.dir(), &target).await?;
    } else {
        tokio::fs::create_dir_all(&target).await?;
    }
    let chosen = (target != state.default_workspace).then_some(target.as_path());
    state.settings.set_workspace_dir(chosen)?;
    Ok(Some(target.display().to_string()))
}

/// Goes back to the app's own workspace folder. Theoremis then restarts to use it.
#[tauri::command]
fn reset_workspace_folder(state: tauri::State<'_, AppState>) -> AppResult<()> {
    state.settings.set_workspace_dir(None)
}

#[tauri::command]
async fn delete_document(state: tauri::State<'_, AppState>, id: String) -> AppResult<()> {
    state.workspace.delete_document(&id).await
}

#[tauri::command]
async fn list_versions(
    state: tauri::State<'_, AppState>,
    document: String,
) -> AppResult<Vec<Version>> {
    state.workspace.versions(&document).await
}

#[tauri::command]
async fn load_version(
    state: tauri::State<'_, AppState>,
    document: String,
    version: String,
) -> AppResult<serde_json::Value> {
    state.workspace.load_version(&document, &version).await
}

/// Keeps the document as saved now as a version, e.g. before an Auto reply changes it.
#[tauri::command]
async fn snapshot_document(
    state: tauri::State<'_, AppState>,
    document: String,
    label: String,
) -> AppResult<Version> {
    state.workspace.snapshot(&document, &label).await
}

/// Saves a file of a document's media. The bytes travel as the raw request body, with the
/// document id and file name in the `x-document` and `x-name` headers.
#[tauri::command]
async fn save_asset(
    state: tauri::State<'_, AppState>,
    request: tauri::ipc::Request<'_>,
) -> AppResult<String> {
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::msg("Expected the file's bytes."));
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| AppError::msg(format!("Missing {name}")))
    };
    let (document, name) = (header("x-document")?, header("x-name")?);
    let bytes = bytes.clone();
    state.workspace.save_asset(&document, &name, &bytes).await?;
    Ok(name)
}

#[tauri::command]
async fn delete_asset(
    state: tauri::State<'_, AppState>,
    document: String,
    name: String,
) -> AppResult<()> {
    state.workspace.delete_asset(&document, &name).await
}

/// Asks where to save a file Theoremis made, such as an export, suggesting its name, and writes it
/// there. The bytes travel as the raw body, the suggested name and the kind of file (for the
/// dialog's filter) in the `x-name` and `x-kind` headers. Returns where it went, or nothing if
/// the person cancelled. Only the person picks the path, so the interface can't write elsewhere.
#[tauri::command]
async fn save_file(
    app: tauri::AppHandle,
    window: tauri::Window,
    request: tauri::ipc::Request<'_>,
) -> AppResult<Option<String>> {
    use tauri_plugin_dialog::DialogExt;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::msg("Expected the file's bytes."));
    };
    let header = |name: &str| {
        request
            .headers()
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::to_string)
            .ok_or_else(|| AppError::msg(format!("Missing {name}")))
    };
    let (name, kind) = (header("x-name")?, header("x-kind")?);
    let extension = name.rsplit_once('.').map(|(_, e)| e.to_string());
    let (tx, rx) = tokio::sync::oneshot::channel();
    let mut dialog = app.dialog().file().set_parent(&window).set_file_name(&name);
    if let Some(extension) = &extension {
        dialog = dialog.add_filter(&kind, &[extension.as_str()]);
    }
    dialog.save_file(move |path| {
        let _ = tx.send(path);
    });
    let Some(path) = rx.await.ok().flatten() else {
        return Ok(None);
    };
    let path = path
        .into_path()
        .map_err(|_| AppError::msg("Theoremis can't save to that location."))?;
    tokio::fs::write(&path, bytes).await?;
    Ok(Some(path.display().to_string()))
}

/// BibTeX for an arXiv id or a DOI, looked up on arXiv or doi.org.
#[tauri::command]
async fn lookup_reference(state: tauri::State<'_, AppState>, text: String) -> AppResult<String> {
    references::lookup(&state.http, &text).await
}

/// Searches arXiv and Crossref, for "is this known?".
#[tauri::command]
async fn search_literature(
    state: tauri::State<'_, AppState>,
    query: String,
) -> AppResult<references::Search> {
    references::search(&state.http, &query).await
}

/// Opens the system's print dialog for the page, which can also save it as a PDF.
#[tauri::command]
fn print_page(webview: tauri::Webview) -> AppResult<()> {
    Ok(webview.print()?)
}

/// Serves `theoremis://localhost/<document id>/<file>` (on Windows,
/// `http://theoremis.localhost/…`) from the document's media, so figures load like any image.
async fn serve_asset(app: tauri::AppHandle, path: String) -> tauri::http::Response<Vec<u8>> {
    use tauri::http::{Response, StatusCode, header};
    let respond = |status: StatusCode, mime: &str, body: Vec<u8>| {
        Response::builder()
            .status(status)
            .header(header::CONTENT_TYPE, mime)
            .header(header::ACCESS_CONTROL_ALLOW_ORIGIN, "*")
            .header(header::CACHE_CONTROL, "no-cache")
            // SVGs are shown as images here, never as documents that run scripts.
            .header(
                header::CONTENT_SECURITY_POLICY,
                "default-src 'none'; style-src 'unsafe-inline'; img-src data:",
            )
            .body(body)
            .expect("a valid response")
    };
    let decoded = percent_decode(path.trim_start_matches('/'));
    let Some((document, name)) = decoded.split_once('/') else {
        return respond(StatusCode::NOT_FOUND, "text/plain", Vec::new());
    };
    let state = app.state::<AppState>();
    match state.workspace.read_asset(document, name).await {
        Ok((bytes, mime)) => respond(StatusCode::OK, mime, bytes),
        Err(_) => respond(StatusCode::NOT_FOUND, "text/plain", Vec::new()),
    }
}

/// Decodes `%XX` escapes: the frontend encodes the whole path as one URL component.
fn percent_decode(text: &str) -> String {
    let hex = |b: u8| (b as char).to_digit(16).map(|d| d as u8);
    let bytes = text.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'%'
            && i + 2 < bytes.len()
            && let (Some(hi), Some(lo)) = (hex(bytes[i + 1]), hex(bytes[i + 2]))
        {
            out.push(hi << 4 | lo);
            i += 3;
        } else {
            out.push(bytes[i]);
            i += 1;
        }
    }
    String::from_utf8_lossy(&out).into_owned()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(tauri_plugin_process::init())
        .register_asynchronous_uri_scheme_protocol("theoremis", |ctx, request, responder| {
            let app = ctx.app_handle().clone();
            let path = request.uri().path().to_string();
            tauri::async_runtime::spawn(async move {
                responder.respond(serve_asset(app, path).await);
            });
        })
        .setup(|app| {
            let config_dir = app.path().app_config_dir()?;
            let data_dir = app.path().app_data_dir()?;
            let http = reqwest::Client::builder()
                .connect_timeout(Duration::from_secs(10))
                .user_agent(concat!("Theoremis/", env!("CARGO_PKG_VERSION")))
                .build()?;
            let vault = chatgpt::vault::Vault::new(
                config_dir.join("chatgpt.json"),
                Box::new(chatgpt::vault::OsKeyStore),
            );
            let settings = SettingsStore::load(config_dir.join("settings.json"));
            // A chosen folder that isn't there (a sync service's, not mounted yet) isn't
            // created: the app's own folder is used, and Settings says so.
            let default_workspace = data_dir.join("workspace");
            let (workspace_dir, workspace_missing) = match settings.workspace_dir() {
                Some(dir) if dir.is_dir() => (dir, None),
                Some(dir) => (default_workspace.clone(), Some(dir)),
                None => (default_workspace.clone(), None),
            };
            app.manage(AppState {
                settings,
                workspace: WorkspaceStore::new(workspace_dir),
                workspace_missing,
                default_workspace,
                chatgpt: ChatGpt::new(vault)?,
                lean: Lean::new(data_dir.join("lean"), app.path().home_dir()?, http.clone()),
                usage: UsageStore::load(data_dir.join("usage.json")),
                http,
                streams: Mutex::new(HashMap::new()),
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            get_settings,
            update_settings,
            list_models,
            chatgpt_session,
            chatgpt_sign_in,
            chatgpt_cancel_sign_in,
            chatgpt_sign_out,
            lean_status,
            lean_setup,
            lean_cancel_setup,
            lean_check,
            chat_stream,
            chat_cancel,
            record_usage,
            load_usage,
            clear_usage,
            load_workspace,
            save_projects,
            load_document,
            save_document,
            delete_document,
            changed_documents,
            list_assets,
            copy_assets,
            workspace_folder,
            choose_workspace_folder,
            reset_workspace_folder,
            list_versions,
            load_version,
            snapshot_document,
            save_asset,
            delete_asset,
            save_file,
            print_page,
            lookup_reference,
            search_literature,
        ])
        .run(tauri::generate_context!())
        .expect("error while running Theoremis");
}

#[cfg(test)]
mod tests {
    use super::percent_decode;

    #[test]
    fn decodes_asset_paths() {
        assert_eq!(percent_decode("d1%2Ffig-1.png"), "d1/fig-1.png");
        assert_eq!(percent_decode("d1/fig.png"), "d1/fig.png");
        assert_eq!(percent_decode("100%"), "100%");
        assert_eq!(percent_decode("%zz%2f"), "%zz/");
    }
}
