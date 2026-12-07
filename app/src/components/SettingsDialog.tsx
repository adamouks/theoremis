import { useEffect, useState, type FormEvent } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { api, errorMessage } from "../lib/api";
import type { ChatGptSession, ModelInfo, ModelRef, Settings, SettingsUpdate } from "../lib/types";
import type { LeanApi } from "../lib/useLean";
import type { Updates, UpdateStatus } from "../lib/useUpdates";
import { BenchmarkSection } from "./BenchmarkSettings";
import { ChatGptAccount } from "./ChatGptAccount";
import { draftOf, readDraft, ResearchSection, UsageSection, type ResearchDraft } from "./ResearchSettings";
import { LeanSetup } from "./LeanSetup";
import { setThemeChoice, useThemeChoice } from "../lib/theme";
import { Close, Monitor, Moon, OllamaMark, OpenAILogo, Sun } from "./Icons";
import { Button } from "./ui/button";
import { Modal, ModalTitle } from "./ui/modal";
import { Segmented } from "./ui/segmented";

interface Props {
  settings: Settings;
  chatgpt: ChatGptSession | null;
  updates: Updates;
  lean: LeanApi;
  onChatgptChange: (session: ChatGptSession) => void;
  /** Saves what's pending and restarts Theoremis, to use another workspace folder. */
  onRestart: () => Promise<void>;
  onClose: () => void;
  onSaved: (settings: Settings) => void;
  /** A shortcut as written on this computer, e.g. ⌘K or Ctrl K. */
  shortcut: (keys: string) => string;
  /** The model chosen in the composer and its effort, which the benchmark runs with. */
  model: ModelRef | null;
  effort?: string;
  models: ModelInfo[];
}

function updateLine(status: UpdateStatus): string {
  switch (status.kind) {
    case "checking":
      return "Checking for updates…";
    case "upToDate":
      return "You have the latest version.";
    case "downloading":
      return `Downloading version ${status.version}${status.percent === null ? "…" : `, ${status.percent}%`}`;
    case "ready":
      return `Version ${status.version} is ready. Restart to finish updating.`;
    case "installing":
      return `Installing ${status.version}…`;
    case "error":
      return status.message;
    default:
      return "Updates download automatically from GitHub releases.";
  }
}

/** Light, dark, or as the system is: the same choice as the switch at the foot of the sidebar. */
function AppearanceSection({ shortcut }: { shortcut: (keys: string) => string }) {
  const choice = useThemeChoice();
  const keys = shortcut("⇧D");
  return (
    <section className="settings-section">
      <h3>Appearance</h3>
      <div className="setting-row">
        <div className="setting-row__text">
          <span className="setting-row__name">Theme</span>
          <span className="setting-row__note">
            {choice === "system"
              ? `Follows your system. ${keys} switches between light and dark.`
              : `Always ${choice}. ${keys} switches to ${choice === "dark" ? "light" : "dark"}.`}
          </span>
        </div>
        <Segmented
          label="Theme"
          value={choice}
          onChange={setThemeChoice}
          options={[
            { value: "system", label: <><Monitor size={13} />System</> },
            { value: "light", label: <><Sun size={13} />Light</> },
            { value: "dark", label: <><Moon size={13} />Dark</> },
          ]}
        />
      </div>
    </section>
  );
}

function LeanSection({ lean }: { lean: LeanApi }) {
  return (
    <section className="settings-section">
      <h3>
        Lean 4 and Mathlib
        <span className="settings-section__tag">Beta</span>
      </h3>
      <LeanSetup lean={lean} />
    </section>
  );
}

export function SettingsDialog({ settings, chatgpt, updates, lean, onChatgptChange, onRestart, onClose, onSaved, shortcut, model, effort, models }: Props) {
  const [displayName, setDisplayName] = useState(settings.displayName);
  const [ollamaBaseUrl, setOllamaBaseUrl] = useState(settings.ollamaBaseUrl);
  const [systemPrompt, setSystemPrompt] = useState(settings.systemPrompt);
  const [research, setResearch] = useState<ResearchDraft>(() => draftOf(settings.research));
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Lean may have been installed or removed outside Theoremis since the last look.
  const refreshLean = lean.refresh;
  useEffect(() => void refreshLean(), [refreshLean]);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    const update: SettingsUpdate = {};
    if (displayName !== settings.displayName) update.displayName = displayName;
    if (ollamaBaseUrl !== settings.ollamaBaseUrl) update.ollamaBaseUrl = ollamaBaseUrl;
    if (systemPrompt !== settings.systemPrompt) update.systemPrompt = systemPrompt;
    const limits = readDraft(research);
    if (typeof limits === "string") {
      setError(limits);
      return;
    }
    if (JSON.stringify(draftOf(limits)) !== JSON.stringify(draftOf(settings.research))) update.research = limits;

    setSaving(true);
    setError(null);
    try {
      onSaved(await api.updateSettings(update));
    } catch (err) {
      setError(errorMessage(err));
      setSaving(false);
    }
  };

  return (
    <Modal onClose={onClose} className="dialog">
      <form className="dialog__form" onSubmit={submit}>
        <header className="dialog__head">
          <ModalTitle>Settings</ModalTitle>
          <Button variant="ghost" size="icon-sm" onClick={onClose} aria-label="Close settings">
            <Close size={12} />
          </Button>
        </header>

        <div className="dialog__body">
          <section className="settings-section">
            <h3>You</h3>
            <label className="field">
              <span>Name</span>
              <input
                value={displayName}
                placeholder="e.g. Élise Moreau"
                onChange={(e) => setDisplayName(e.target.value)}
              />
              <small>Shown on your documents and on what you ask the collaborator.</small>
            </label>
          </section>

          <AppearanceSection shortcut={shortcut} />

          <section className="settings-section">
            <h3>
              <OpenAILogo size={14} />
              ChatGPT
            </h3>
            <ChatGptAccount session={chatgpt} onChange={onChatgptChange} />
          </section>

          <section className="settings-section">
            <h3>
              <OllamaMark size={14} />
              Ollama
            </h3>
            <label className="field">
              <span>Server URL</span>
              <input
                type="url"
                spellCheck={false}
                placeholder={settings.defaultOllamaBaseUrl}
                value={ollamaBaseUrl}
                onChange={(e) => setOllamaBaseUrl(e.target.value)}
              />
              <small>
                Runs models on this computer.{" "}
                <button type="button" className="link-button" onClick={() => void openUrl("https://ollama.com/download")}>
                  Download Ollama
                </button>
                , then get a model with <code>ollama pull qwen3:8b</code>.
              </small>
            </label>
          </section>

          <WorkspaceSection onRestart={onRestart} />

          <LeanSection lean={lean} />

          <section className="settings-section">
            <h3>Collaborator</h3>
            <label className="field">
              <span>Standing instructions</span>
              <textarea
                rows={4}
                placeholder="e.g. Prefer elementary arguments. I work in analytic number theory."
                value={systemPrompt}
                onChange={(e) => setSystemPrompt(e.target.value)}
              />
              <small>Added to every request, for every model.</small>
            </label>
          </section>

          <ResearchSection draft={research} onChange={setResearch} />

          <UsageSection />

          <BenchmarkSection
            model={model}
            info={models.find((m) => model && m.provider === model.provider && m.id === model.model)}
            {...(effort ? { effort } : {})}
            research={readDraft(research)}
            models={models}
            leanReady={!!lean.status?.ready}
          />

          <section className="settings-section">
            <h3>Updates</h3>
            <div className="update-panel">
              <p className={`update-panel__line${updates.status.kind === "error" ? " is-error" : ""}`}>
                {updates.version && <span className="update-panel__version">Theoremis {updates.version}. </span>}
                {updateLine(updates.status)}
              </p>
              {updates.status.kind === "ready" || updates.status.kind === "installing" ? (
                <button
                  type="button"
                  className="button button--primary button--small"
                  onClick={() => void updates.restart()}
                  disabled={updates.status.kind === "installing"}
                >
                  Restart to update
                </button>
              ) : (
                <button
                  type="button"
                  className="button button--small"
                  onClick={() => void updates.checkNow()}
                  disabled={updates.status.kind === "checking" || updates.status.kind === "downloading"}
                >
                  Check for updates
                </button>
              )}
            </div>
          </section>

          {error && (
            <p className="dialog__error" role="alert">
              {error}
            </p>
          )}
        </div>

        <footer className="dialog__foot">
          <Button variant="outline" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" disabled={saving}>
            {saving ? "Saving…" : "Save"}
          </Button>
        </footer>
      </form>
    </Modal>
  );
}

/**
 * Where the workspace lives. In a folder Dropbox, iCloud Drive or OneDrive shares, co-authors
 * and other computers work on the same documents; Theoremis never saves over their changes.
 */
function WorkspaceSection({ onRestart }: { onRestart: () => Promise<void> }) {
  const [folder, setFolder] = useState<{ path: string; chosen: boolean; missing: string | null } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    api.workspaceFolder().then(setFolder, (err) => setError(errorMessage(err)));
  }, []);

  const choose = async (copy: boolean) => {
    setBusy(true);
    setError(null);
    try {
      const path = await api.chooseWorkspaceFolder(copy);
      if (path) await onRestart();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="settings-section">
      <h3>Workspace</h3>
      <div className="field">
        <span>{folder?.chosen ? "Your folder" : "Folder"}</span>
        <code className="workspace-path" title={folder?.path}>
          {folder?.path ?? "…"}
        </code>
        {folder?.missing && <small className="workspace-missing">{folder.missing} isn’t available, so Theoremis is using its own folder until it is.</small>}
        <small>
          Keep the workspace in a folder Dropbox, iCloud Drive or OneDrive shares to work on it from other computers or with co-authors. If a document changes in two
          places at once, Theoremis keeps both versions. Theoremis restarts to use another folder.
        </small>
      </div>
      <div className="workspace-actions">
        <button type="button" className="button button--small" disabled={busy} onClick={() => void choose(true)}>
          Move to a folder…
        </button>
        <button type="button" className="button button--small" disabled={busy} onClick={() => void choose(false)}>
          Open a shared folder…
        </button>
        {folder?.chosen && (
          <button
            type="button"
            className="text-button"
            disabled={busy}
            onClick={async () => {
              await api.resetWorkspaceFolder();
              await onRestart();
            }}
          >
            Use Theoremis’s own folder
          </button>
        )}
      </div>
      <small className="workspace-note">
        Moving copies your documents into the folder, beside anything already there, and leaves the originals where they are. Opening a shared folder uses
        the documents in it as they are.
      </small>
      {error && (
        <p className="dialog__error" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
