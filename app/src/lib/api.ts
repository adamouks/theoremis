import { Channel, convertFileSrc, invoke } from "@tauri-apps/api/core";
import type { Allowance, UsageLedger, UsageRow } from "./usage";
import type {
  ChatGptSession,
  ChatMessage,
  LeanCheck,
  LeanSetupEvent,
  LeanStatus,
  LiteratureSearch,
  Doc,
  DocumentSummary,
  Project,
  Provider,
  ProviderStatus,
  Settings,
  SettingsUpdate,
  StreamEvent,
  ToolSpec,
  Version,
  Workspace,
} from "./types";

export interface StreamRequest {
  requestId: string;
  provider: Provider;
  model: string;
  messages: ChatMessage[];
  /** Tools the model may call (Auto mode). Calls arrive as `toolCall` events. */
  tools?: ToolSpec[];
  /** How hard to think, one of the model's `efforts`. */
  effort?: string;
  /** Requests sharing a long prefix pass the same key, so the provider can reuse its prompt cache (ChatGPT). */
  cacheKey?: string;
  onEvent: (event: StreamEvent) => void;
}

/** A document's file changed elsewhere since it was read here, so it wasn't saved over. */
export class SaveConflict extends Error {
  constructor(readonly documentId: string) {
    super("This document was changed on another computer.");
  }
}

/** Typed wrappers around the Rust commands in src-tauri/src/lib.rs. */
export const api = {
  getSettings: () => invoke<Settings>("get_settings"),
  updateSettings: (update: SettingsUpdate) => invoke<Settings>("update_settings", { update }),
  listModels: () => invoke<ProviderStatus[]>("list_models"),

  chatgptSession: () => invoke<ChatGptSession>("chatgpt_session"),
  /**
   * Opens ChatGPT's sign-in page in the browser and resolves once the person finishes there.
   * `fresh` sets the saved account aside so a different one can sign in.
   */
  chatgptSignIn: (fresh = false) => invoke<ChatGptSession>("chatgpt_sign_in", { fresh }),
  chatgptCancelSignIn: () => invoke<boolean>("chatgpt_cancel_sign_in"),
  chatgptSignOut: () => invoke<ChatGptSession>("chatgpt_sign_out"),

  /**
   * Resolves once the reply is complete or cancelled and every streamed event has been
   * delivered; rejects with a readable message on failure.
   */
  async streamChat({ requestId, provider, model, messages, tools, effort, cacheKey, onEvent }: StreamRequest) {
    let markDone = () => {};
    const done = new Promise<void>((resolve) => (markDone = resolve));
    const channel = new Channel<StreamEvent | { type: "done" }>();
    channel.onmessage = (event) => (event.type === "done" ? markDone() : onEvent(event));

    const outcome = await invoke<{ cancelled: boolean }>("chat_stream", {
      requestId,
      provider,
      model,
      messages,
      tools: tools?.length ? tools : null,
      effort: effort ?? null,
      cacheKey: cacheKey ?? null,
      onEvent: channel,
    }).then(
      (value) => ({ ok: true as const, value }),
      (error: unknown) => ({ ok: false as const, error }),
    );
    // Channel messages travel separately from the command result; wait for the
    // backend's final marker so trailing deltas aren't lost.
    await Promise.race([done, new Promise((resolve) => window.setTimeout(resolve, 1500))]);
    if (!outcome.ok) throw outcome.error;
    return outcome.value;
  },
  cancelChat: (requestId: string) => invoke<boolean>("chat_cancel", { requestId }),

  /** The usage record on this computer: totals by day and attribution, and the plan windows last reported. */
  loadUsage: () => invoke<UsageLedger>("load_usage"),
  recordUsage: (rows: UsageRow[], allowance: Allowance | null) => invoke<void>("record_usage", { rows, allowance }),
  clearUsage: () => invoke<UsageLedger>("clear_usage"),

  leanStatus: () => invoke<LeanStatus>("lean_status"),
  /** Installs Lean and downloads Mathlib; resolves with the new status when done. */
  leanSetup: (onEvent: (event: LeanSetupEvent) => void) => {
    const channel = new Channel<LeanSetupEvent>();
    channel.onmessage = onEvent;
    return invoke<LeanStatus>("lean_setup", { onEvent: channel });
  },
  leanCancelSetup: () => invoke<boolean>("lean_cancel_setup"),
  leanCheck: (code: string) => invoke<LeanCheck>("lean_check", { code }),

  loadWorkspace: () => invoke<Workspace>("load_workspace"),
  saveProjects: (projects: Project[]) => invoke<void>("save_projects", { projects }),
  loadDocument: (id: string) => invoke<Doc>("load_document", { id }),
  /**
   * Saves a document. Rejects with a `SaveConflict` without saving when its file changed since
   * it was last read or written here: on another computer, or by a co-author.
   */
  saveDocument: async (document: Doc) => {
    const summary = await invoke<DocumentSummary | null>("save_document", { document });
    if (!summary) throw new SaveConflict(document.id);
    return summary;
  },
  /** Of `ids`, the documents changed on disk since they were last read or written here. */
  changedDocuments: (ids: string[]) => invoke<string[]>("changed_documents", { ids }),
  listAssets: (document: string) => invoke<string[]>("list_assets", { document }),
  copyAssets: (from: string, to: string) => invoke<void>("copy_assets", { from, to }),
  workspaceFolder: () => invoke<{ path: string; chosen: boolean; missing: string | null }>("workspace_folder"),
  /** Asks for a folder (e.g. a shared Dropbox one) and keeps the workspace there; Theoremis then restarts. */
  chooseWorkspaceFolder: (copy: boolean) => invoke<string | null>("choose_workspace_folder", { copy }),
  resetWorkspaceFolder: () => invoke<void>("reset_workspace_folder"),
  deleteDocument: (id: string) => invoke<void>("delete_document", { id }),
  /** A document's kept versions, newest first. */
  listVersions: (document: string) => invoke<Version[]>("list_versions", { document }),
  loadVersion: (document: string, version: string) => invoke<Doc>("load_version", { document, version }),
  /** Keeps the document as saved now, e.g. before an Auto reply changes it. */
  snapshotDocument: (document: string, label: string) => invoke<Version>("snapshot_document", { document, label }),

  /** Keeps a file with a document's media under `name`, an id plus extension such as `3f2a….png`. */
  saveAsset: (documentId: string, name: string, bytes: Uint8Array) =>
    invoke<string>("save_asset", bytes, { headers: { "x-document": documentId, "x-name": name } }),
  deleteAsset: (documentId: string, name: string) => invoke<void>("delete_asset", { document: documentId, name }),

  /**
   * Asks where to save a file, suggesting `name`, and writes `bytes` there. `kind` names the
   * type for the dialog, e.g. "LaTeX source". Resolves to the path, or null if cancelled.
   */
  saveFile: (name: string, kind: string, bytes: Uint8Array) =>
    invoke<string | null>("save_file", bytes, { headers: { "x-name": name, "x-kind": kind } }),
  /** Papers on arXiv and Crossref for a search, for "is this known?". */
  searchLiterature: (query: string) => invoke<LiteratureSearch>("search_literature", { query }),
  /** BibTeX for an arXiv id or a DOI, looked up on arXiv or doi.org. Its key is a placeholder. */
  lookupReference: (text: string) => invoke<string>("lookup_reference", { text }),
  /** The system's print dialog for the page, which can also save it as a PDF. */
  printPage: () => invoke<void>("print_page"),
};

/** Where the webview loads a document's media from (the `theoremis` URI scheme). */
export function assetUrl(documentId: string, name: string): string {
  return convertFileSrc(`${documentId}/${name}`, "theoremis");
}

/** Tauri rejects with the serialized `AppError` string; anything else is unexpected. */
export function errorMessage(err: unknown): string {
  if (typeof err === "string") return err;
  if (err instanceof Error) return err.message;
  return "Something went wrong.";
}
