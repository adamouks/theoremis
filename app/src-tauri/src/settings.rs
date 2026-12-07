use std::collections::BTreeMap;
use std::path::{Path, PathBuf};
use std::sync::Mutex;

use serde::{Deserialize, Serialize};

use crate::error::{AppError, AppResult};
use crate::providers::Provider;

pub const DEFAULT_OLLAMA_URL: &str = "http://127.0.0.1:11434";

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct ModelRef {
    pub provider: Provider,
    pub model: String,
}

/// What is persisted to `settings.json`. Empty strings mean "use the default".
///
/// Holds no secrets: the ChatGPT sign-in is kept separately, encrypted.
#[derive(Serialize, Deserialize, Clone, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct StoredSettings {
    pub ollama_base_url: String,
    pub system_prompt: String,
    pub display_name: String,
    pub last_model: Option<ModelRef>,
    /// The first-run introduction has been completed (or skipped).
    pub onboarded: bool,
    /// The collaborator works on its own (Auto) instead of only proposing (Manual).
    pub auto_mode: bool,
    /// With Auto on, the collaborator convenes a seminar of members instead of working alone.
    pub seminar: bool,
    /// With Auto on, a Research Council deliberates over the seminar (takes precedence over
    /// `seminar`).
    pub council: bool,
    /// The effort chosen for each model, keyed `provider:model`, e.g. `chatgpt:gpt-5` → `high`.
    pub efforts: BTreeMap<String, String>,
    /// How research sessions (Seminar and Council) may spend.
    pub research: ResearchSettings,
    /// Where the workspace lives, if not in the app's data folder: a folder a sync service
    /// shares, for instance. Changed only through `set_workspace_dir`.
    pub workspace_dir: String,
}

/// What a research session (Seminar or Council) may spend, and how it may route work. Limits are
/// per session unless they say otherwise; zero means no limit where a field says so.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
#[serde(default, rename_all = "camelCase")]
pub struct ResearchSettings {
    /// Inference requests a session may make, coordination included.
    pub requests: u32,
    /// Tokens a session may use (provider-reported, or estimated where not reported); 0: no limit.
    pub tokens: u64,
    /// Minutes a session may run.
    pub minutes: u32,
    /// Agents working at once. A provider's own limit may be lower (Ollama runs one at a time).
    pub concurrent: u32,
    /// Tool calls a session's agents may make.
    pub tool_calls: u32,
    /// The share of a session's requests the Chair and the Council may spend coordinating, in percent.
    pub coordination_percent: u32,
    /// Requests a day for each provider, across every reply in every mode; absent or 0: no limit.
    pub daily_requests: BTreeMap<String, u32>,
    /// Whether a Seminar may call the Council when its work needs it and the budget allows.
    pub council_escalation: bool,
    /// Whether light tasks (lookups, citation checks, edits) may go to a lighter model of the same
    /// provider. Never another provider.
    pub route_light_tasks: bool,
}

impl Default for ResearchSettings {
    fn default() -> Self {
        Self {
            requests: 80,
            tokens: 0,
            minutes: 30,
            concurrent: 3,
            tool_calls: 400,
            coordination_percent: 25,
            daily_requests: BTreeMap::new(),
            council_escalation: true,
            route_light_tasks: true,
        }
    }
}

impl ResearchSettings {
    fn validate(self) -> AppResult<Self> {
        let within = |value: u64, low: u64, high: u64, what: &str| {
            if (low..=high).contains(&value) {
                Ok(())
            } else {
                Err(AppError::msg(format!(
                    "{what} must be between {low} and {high}."
                )))
            }
        };
        within(self.requests.into(), 1, 5000, "Requests per session")?;
        within(self.minutes.into(), 1, 1440, "Minutes per session")?;
        within(self.concurrent.into(), 1, 16, "Agents at once")?;
        within(self.tool_calls.into(), 1, 20000, "Tool calls per session")?;
        within(
            self.coordination_percent.into(),
            5,
            60,
            "The coordination share",
        )?;
        if self.tokens > 1_000_000_000 {
            return Err(AppError::msg(
                "Tokens per session must be at most a billion.",
            ));
        }
        for (provider, cap) in &self.daily_requests {
            if !matches!(provider.as_str(), "ollama" | "chatgpt") {
                return Err(AppError::msg(format!(
                    "There is no provider called {provider}."
                )));
            }
            within((*cap).into(), 0, 100_000, "Requests a day")?;
        }
        Ok(self)
    }
}

/// The settings as the frontend sees them.
#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct SettingsView {
    pub ollama_base_url: String,
    pub default_ollama_base_url: String,
    pub system_prompt: String,
    pub display_name: String,
    pub last_model: Option<ModelRef>,
    pub onboarded: bool,
    pub auto_mode: bool,
    pub seminar: bool,
    pub council: bool,
    pub efforts: BTreeMap<String, String>,
    pub research: ResearchSettings,
}

/// A partial update. `None` leaves a field untouched.
#[derive(Deserialize, Debug, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct SettingsUpdate {
    pub ollama_base_url: Option<String>,
    pub system_prompt: Option<String>,
    pub display_name: Option<String>,
    pub last_model: Option<ModelRef>,
    pub onboarded: Option<bool>,
    pub auto_mode: Option<bool>,
    pub seminar: Option<bool>,
    pub council: Option<bool>,
    /// Replaces every model's chosen effort.
    pub efforts: Option<BTreeMap<String, String>>,
    /// Replaces the research limits, after checking them.
    pub research: Option<ResearchSettings>,
}

pub struct SettingsStore {
    path: PathBuf,
    inner: Mutex<StoredSettings>,
}

impl SettingsStore {
    pub fn load(path: PathBuf) -> Self {
        let raw = std::fs::read(&path)
            .ok()
            .and_then(|bytes| serde_json::from_slice::<serde_json::Value>(&bytes).ok());
        let stored: StoredSettings = raw
            .as_ref()
            .and_then(|value| serde_json::from_value(value.clone()).ok())
            .unwrap_or_default();
        // Earlier builds kept an OpenAI API key here in plain text. It's no longer used, so
        // don't leave it lying around.
        if raw.is_some_and(|value| value.get("openaiApiKey").is_some()) {
            let _ = serde_json::to_vec_pretty(&stored)
                .map_err(AppError::from)
                .and_then(|bytes| write_private(&path, &bytes));
        }
        Self {
            path,
            inner: Mutex::new(stored),
        }
    }

    pub fn snapshot(&self) -> StoredSettings {
        self.inner.lock().expect("settings lock poisoned").clone()
    }

    pub fn view(&self) -> SettingsView {
        view_of(&self.snapshot(), &EnvVars::from_process())
    }

    pub fn update(&self, update: SettingsUpdate) -> AppResult<SettingsView> {
        // Holding the lock across the write keeps concurrent updates in order on disk, and
        // applying to a copy means a rejected update changes nothing.
        let mut guard = self.inner.lock().expect("settings lock poisoned");
        let mut next = guard.clone();
        apply_update(&mut next, update)?;
        write_private(&self.path, &serde_json::to_vec_pretty(&next)?)?;
        *guard = next;
        Ok(view_of(&guard, &EnvVars::from_process()))
    }

    /// The workspace folder chosen, if one was.
    pub fn workspace_dir(&self) -> Option<PathBuf> {
        let dir = self.snapshot().workspace_dir;
        (!dir.trim().is_empty()).then(|| PathBuf::from(dir))
    }

    /// Chooses the workspace folder; `None` goes back to the app's own.
    pub fn set_workspace_dir(&self, dir: Option<&Path>) -> AppResult<()> {
        let mut guard = self.inner.lock().expect("settings lock poisoned");
        let mut next = guard.clone();
        next.workspace_dir = dir.map(|d| d.display().to_string()).unwrap_or_default();
        write_private(&self.path, &serde_json::to_vec_pretty(&next)?)?;
        *guard = next;
        Ok(())
    }

    pub fn ollama_base_url(&self) -> String {
        resolve_ollama_url(&self.snapshot().ollama_base_url, &EnvVars::from_process())
    }
}

/// Environment fallbacks, captured explicitly so resolution is testable.
#[derive(Default)]
struct EnvVars {
    ollama_host: Option<String>,
}

impl EnvVars {
    fn from_process() -> Self {
        Self {
            ollama_host: std::env::var("OLLAMA_HOST")
                .ok()
                .filter(|v| !v.trim().is_empty()),
        }
    }
}

fn apply_update(settings: &mut StoredSettings, update: SettingsUpdate) -> AppResult<()> {
    if let Some(url) = update.ollama_base_url {
        settings.ollama_base_url = validate_url(&url)?;
    }
    if let Some(prompt) = update.system_prompt {
        settings.system_prompt = prompt;
    }
    if let Some(name) = update.display_name {
        settings.display_name = name.trim().to_string();
    }
    if update.last_model.is_some() {
        settings.last_model = update.last_model;
    }
    if let Some(onboarded) = update.onboarded {
        settings.onboarded = onboarded;
    }
    if let Some(auto_mode) = update.auto_mode {
        settings.auto_mode = auto_mode;
    }
    if let Some(seminar) = update.seminar {
        settings.seminar = seminar;
    }
    if let Some(council) = update.council {
        settings.council = council;
    }
    if let Some(efforts) = update.efforts {
        settings.efforts = efforts;
    }
    if let Some(research) = update.research {
        settings.research = research.validate()?;
    }
    Ok(())
}

/// Accepts an empty string (use the default) or an http(s) URL; strips trailing slashes.
fn validate_url(raw: &str) -> AppResult<String> {
    let url = raw.trim().trim_end_matches('/');
    if url.is_empty() {
        return Ok(String::new());
    }
    if !(url.starts_with("http://") || url.starts_with("https://")) {
        return Err(AppError::msg(format!(
            "\"{url}\" is not a valid URL. It should start with http:// or https://"
        )));
    }
    Ok(url.to_string())
}

fn view_of(settings: &StoredSettings, env: &EnvVars) -> SettingsView {
    SettingsView {
        ollama_base_url: settings.ollama_base_url.clone(),
        default_ollama_base_url: resolve_ollama_url("", env),
        system_prompt: settings.system_prompt.clone(),
        display_name: settings.display_name.clone(),
        last_model: settings.last_model.clone(),
        onboarded: settings.onboarded,
        auto_mode: settings.auto_mode,
        seminar: settings.seminar,
        council: settings.council,
        efforts: settings.efforts.clone(),
        research: settings.research.clone(),
    }
}

fn resolve_ollama_url(configured: &str, env: &EnvVars) -> String {
    if !configured.is_empty() {
        return configured.to_string();
    }
    match &env.ollama_host {
        Some(host) => normalize_ollama_host(host),
        None => DEFAULT_OLLAMA_URL.to_string(),
    }
}

/// `OLLAMA_HOST` is often a bare `host:port` or a bind address like `0.0.0.0`.
fn normalize_ollama_host(host: &str) -> String {
    let host = host.trim().trim_end_matches('/');
    let (scheme, rest) = match host.split_once("://") {
        Some((scheme, rest)) => (scheme, rest),
        None => ("http", host),
    };
    let (name, port) = match rest.rsplit_once(':') {
        Some((name, port)) if !port.is_empty() && port.chars().all(|c| c.is_ascii_digit()) => {
            (name, port)
        }
        _ => (rest, "11434"),
    };
    let name = match name {
        "" | "0.0.0.0" => "127.0.0.1",
        "[::]" => "[::1]",
        other => other,
    };
    format!("{scheme}://{name}:{port}")
}

/// Writes a file readable only by the current user (on Unix), via a temp file + rename.
pub(crate) fn write_private(path: &Path, bytes: &[u8]) -> AppResult<()> {
    if let Some(parent) = path.parent() {
        std::fs::create_dir_all(parent)?;
    }
    let tmp = path.with_extension("json.tmp");
    {
        let mut options = std::fs::OpenOptions::new();
        options.write(true).create(true).truncate(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            options.mode(0o600);
        }
        use std::io::Write;
        let mut file = options.open(&tmp)?;
        file.write_all(bytes)?;
        file.sync_all()?;
    }
    std::fs::rename(&tmp, path)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn research_limits_default_and_are_checked() {
        // Settings saved before research limits existed read as the defaults.
        let old: StoredSettings =
            serde_json::from_str(r#"{"autoMode":true,"seminar":true}"#).unwrap();
        assert_eq!(old.research, ResearchSettings::default());
        assert!(!old.council);

        let mut settings = StoredSettings::default();
        let limits = ResearchSettings {
            requests: 120,
            daily_requests: BTreeMap::from([("chatgpt".to_string(), 500)]),
            ..ResearchSettings::default()
        };
        apply_update(
            &mut settings,
            SettingsUpdate {
                research: Some(limits.clone()),
                council: Some(true),
                ..SettingsUpdate::default()
            },
        )
        .unwrap();
        assert_eq!(settings.research, limits);
        assert!(settings.council);

        for bad in [
            ResearchSettings {
                requests: 0,
                ..ResearchSettings::default()
            },
            ResearchSettings {
                concurrent: 64,
                ..ResearchSettings::default()
            },
            ResearchSettings {
                daily_requests: BTreeMap::from([("elsewhere".to_string(), 5)]),
                ..ResearchSettings::default()
            },
        ] {
            let mut copy = settings.clone();
            assert!(
                apply_update(
                    &mut copy,
                    SettingsUpdate {
                        research: Some(bad),
                        ..SettingsUpdate::default()
                    },
                )
                .is_err()
            );
        }
    }

    #[test]
    fn ollama_host_normalization() {
        assert_eq!(normalize_ollama_host("0.0.0.0"), "http://127.0.0.1:11434");
        assert_eq!(
            normalize_ollama_host("0.0.0.0:8080"),
            "http://127.0.0.1:8080"
        );
        assert_eq!(normalize_ollama_host("myhost:11434"), "http://myhost:11434");
        assert_eq!(
            normalize_ollama_host("https://ollama.example.com:443/"),
            "https://ollama.example.com:443"
        );
        assert_eq!(normalize_ollama_host("box"), "http://box:11434");
    }

    #[test]
    fn configured_url_wins_over_env() {
        let env = EnvVars {
            ollama_host: Some("remote:1234".into()),
        };
        assert_eq!(resolve_ollama_url("", &env), "http://remote:1234");
        assert_eq!(
            resolve_ollama_url("http://localhost:9999", &env),
            "http://localhost:9999"
        );
        assert_eq!(
            resolve_ollama_url("", &EnvVars::default()),
            DEFAULT_OLLAMA_URL
        );
    }

    #[test]
    fn update_validates_urls() {
        let mut settings = StoredSettings::default();
        apply_update(
            &mut settings,
            SettingsUpdate {
                ollama_base_url: Some("http://localhost:11434/".into()),
                ..Default::default()
            },
        )
        .unwrap();
        assert_eq!(settings.ollama_base_url, "http://localhost:11434");

        let err = apply_update(
            &mut settings,
            SettingsUpdate {
                ollama_base_url: Some("localhost:11434".into()),
                ..Default::default()
            },
        );
        assert!(err.is_err());
    }

    #[test]
    fn older_settings_files_still_load() {
        // Earlier builds stored an API key and called ChatGPT models `openai`.
        let stored: StoredSettings = serde_json::from_str(
            r#"{"ollamaBaseUrl":"","openaiApiKey":"sk-old","openaiBaseUrl":"","systemPrompt":"Be rigorous.","lastModel":{"provider":"openai","model":"gpt-5"}}"#,
        )
        .unwrap();
        assert_eq!(stored.system_prompt, "Be rigorous.");
        assert_eq!(stored.last_model.unwrap().provider, Provider::Chatgpt);
        // People upgrading from a build without the introduction see it once.
        assert!(!stored.onboarded);
        // The collaborator stays in Manual until someone chooses Auto or Seminar.
        assert!(!stored.auto_mode);
        assert!(!stored.seminar);
        let saved = serde_json::to_string(&StoredSettings::default()).unwrap();
        assert!(!saved.contains("openaiApiKey"));
    }

    #[test]
    fn store_round_trips_through_disk() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("nested").join("settings.json");
        let store = SettingsStore::load(path.clone());
        store
            .update(SettingsUpdate {
                system_prompt: Some("Be rigorous.".into()),
                onboarded: Some(true),
                auto_mode: Some(true),
                seminar: Some(true),
                efforts: Some(BTreeMap::from([("chatgpt:gpt-6".into(), "high".into())])),
                ..Default::default()
            })
            .unwrap();

        let reloaded = SettingsStore::load(path.clone());
        assert_eq!(reloaded.snapshot().system_prompt, "Be rigorous.");
        assert!(reloaded.view().onboarded);
        assert!(reloaded.view().auto_mode);
        assert!(reloaded.view().seminar);
        assert_eq!(reloaded.view().efforts["chatgpt:gpt-6"], "high");

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
