import { memo, useContext, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { createPortal } from "react-dom";
import { api, assetUrl, errorMessage } from "../lib/api";
import { readAttachment } from "../lib/attachments";
import { effortLabel } from "../lib/effort";
import { MODE_LABELS } from "../lib/prompts";
import { ACCEPTED_FILES } from "../lib/sources";
import { clockTime, timeAgo } from "../lib/text";
import {
  PROVIDER_LABELS,
  type Attachment,
  type Context,
  type Doc,
  type Effort,
  type Mode,
  type ModelRef,
  type LeanStatus,
  type ProviderStatus,
  type StoredLeanCheck,
  type Thread,
  type Paper,
  type ThreadMessage,
  type Work,
} from "../lib/types";
import { splitProposals, type NumberedBlock } from "../lib/doc";
import { numberEquations } from "../lib/text";
import { AgentTimeline } from "./ai/AgentTimeline";
import { EffortMenu } from "./ai/EffortMenu";
import { Reasoning } from "./ai/Reasoning";
import { SeminarView } from "./ai/SeminarView";
import { Sources } from "./ai/Sources";
import { Working } from "./ai/Working";
import { AutoTextarea } from "./AutoTextarea";
import type { Pin } from "./Block";
import { ArrowDown, ArrowUp, Check, ChevronDown, Close, CollaboratorGlyph, Copy, ImportFile, More, PanelRight, Paperclip, PlusLarge, Retry, StatusGlyph, StopSquare } from "./Icons";
import { LeanCheckPanel } from "./LeanCheck";
import { Markdown, MediaContext, type CodeFooter } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { useMenu } from "./useMenu";

/** The ways to ask besides a plain question, offered on the menu beside Send. */
const COMPOSER_MODES: Mode[] = ["gaps", "challenge", "explore", "formalize", "literature"];

const MODE_NOTES: Partial<Record<Mode, string>> = {
  gaps: "Check the argument step by step and rate each gap.",
  challenge: "Look for counterexamples and hidden assumptions.",
  explore: "Test small cases, look for patterns and related results.",
  formalize: "Write it in Lean 4 with Mathlib, ready to check.",
  literature: "Search arXiv and Crossref for the result.",
};

/** Ways to start a thread, after Prompt Kit's prompt suggestions (MIT, see THIRD_PARTY_NOTICES.md). */
const SUGGESTIONS = {
  manual: ["Where is this argument weakest?", "What should I prove next?", "Explain the key idea plainly", "Suggest a cleaner proof"],
  auto: ["Prove the open statements and check them in Lean", "Find the gaps in this proof and fix them", "Formalize the main theorem in Lean", "Graph the functions in this document"],
  seminar: ["Prove the main theorem, look for gaps and check it in Lean", "Review this proof from every angle", "Formalize the main result and graph it", "Fill the gaps, then tighten the exposition"],
};

/** The three ways the collaborator works, as the composer offers them. */
const WORKS: { work: Work; label: string; note: string }[] = [
  { work: "manual", label: "Manual", note: "Proposes changes. Nothing changes until you accept them." },
  { work: "auto", label: "Auto", note: "Edits the document, checks proofs in Lean and draws graphs. You can undo all of it." },
  { work: "seminar", label: "Seminar", note: "Convenes up to four members who work on the document at once. You can undo all of it." },
];

export interface CollaboratorActions {
  onSend: (mode: Mode, text: string, attachments: Attachment[]) => void;
  onStop: () => void;
  onRetry: (threadId: string) => void;
  onNewThread: () => void;
  onSelectThread: (threadId: string) => void;
  onCollapse: () => void;
  onSetContext: (context: Context | null) => void;
  onShowBlock: (blockId: string) => void;
  onAcceptRevision: (threadId: string, messageId: string) => void;
  onEditRevision: (threadId: string, messageId: string) => void;
  onRejectRevision: (threadId: string, messageId: string) => void;
  onUndoRevision: (threadId: string, messageId: string) => void;
  /** Takes back everything an Auto or Seminar reply changed. */
  onUndoAgent: (threadId: string, messageId: string) => void;
  onSetWork: (work: Work) => void;
  onInsertSuggestion: (threadId: string, messageId: string) => void;
  /** Adds a paper a search found to the document's references; resolves to its key. */
  onAddReference: (paper: Paper) => Promise<string>;
  onSelectModel: (model: ModelRef) => void;
  onRefreshModels: () => void;
  onOpenSettings: () => void;
  onLeanChecked: (threadId: string, messageId: string, check: StoredLeanCheck) => void;
  onMarkVerified: (blockId: string) => void;
  /** Sends a follow-up in the current thread, e.g. Lean's errors with a request to fix them. */
  onFollowUp: (mode: Mode, text: string) => void;
}

interface Props extends CollaboratorActions {
  doc: Doc;
  numbered: NumberedBlock[];
  thread: Thread | null;
  context: Context | null;
  providers: ProviderStatus[];
  lean: LeanStatus | null;
  modelsLoading: boolean;
  model: ModelRef | null;
  hasModel: boolean;
  /** Whether the chosen model sees images. */
  vision: boolean;
  /** How the collaborator is chosen to work, and whether the chosen model can act (call tools). */
  work: Work;
  canAct: boolean;
  /** How hard the chosen model can think, and the effort chosen for it. */
  efforts: Effort[];
  effort: string | undefined;
  onSetEffort: (effort: string) => void;
  /** Files dropped on the window to attach to the next question. */
  dropped: { files: File[]; nonce: number } | null;
  streamingMessageId: string | null;
  busyElsewhere: boolean;
  displayName: string;
  pins: Map<string, Pin>;
  focusKey: number;
  shortcut: (keys: string) => string;
}

export function Collaborator(props: Props) {
  const { doc, thread, context, streamingMessageId, onCollapse, shortcut } = props;
  const threadMenu = useMenu();
  const [prefill, setPrefill] = useState<{ text: string; nonce: number } | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const pinned = useRef(true);
  /** The reader has scrolled up far enough to want a way back to the latest. */
  const [behind, setBehind] = useState(false);

  const measure = (el: HTMLDivElement) => {
    const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
    pinned.current = gap < 60;
    setBehind(gap > 160);
  };

  // Follow a streaming reply only while the reader is already at the bottom.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    if (pinned.current) el.scrollTop = el.scrollHeight;
    measure(el);
  }, [thread]);

  const closeThreads = threadMenu.setOpen;
  useEffect(() => {
    pinned.current = true;
    closeThreads(false);
  }, [thread?.id, doc.id, closeThreads]);

  const threads = [...doc.threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const last = thread?.messages[thread.messages.length - 1];

  return (
    <aside className="panel">
      <header className="panel-header">
        <div className="panel-title">
          <span className="panel-title__name">Collaborator</span>
          <div className="menu-anchor panel-title__thread" ref={threadMenu.ref}>
            {(thread || threads.length > 0) && (
              <button
                type="button"
                className="thread-switch"
                aria-haspopup="menu"
                aria-expanded={threadMenu.open}
                disabled={threads.length === 0}
                onClick={() => threadMenu.setOpen((o) => !o)}
                title="Conversations about this document"
              >
                <span>{thread?.title ?? "New conversation"}</span>
                {threads.length > 0 && <ChevronDown size={10} />}
              </button>
            )}
            {threadMenu.open && (
              <div className="menu thread-menu" role="menu">
                <div className="menu__label">Conversations about this document</div>
                {threads.map((t) => (
                  <button
                    key={t.id}
                    type="button"
                    role="menuitemradio"
                    aria-checked={t.id === thread?.id}
                    className={`menu__item${t.id === thread?.id ? " is-active" : ""}`}
                    onClick={() => {
                      props.onSelectThread(t.id);
                      threadMenu.setOpen(false);
                    }}
                  >
                    <span className="menu__check">{t.id === thread?.id && <Check />}</span>
                    <span className="thread-menu__title">{t.title}</span>
                    <span className="menu__hint">{timeAgo(t.updatedAt)}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="panel-actions">
          <ModelPicker
            providers={props.providers}
            loading={props.modelsLoading}
            selected={props.model}
            onSelect={props.onSelectModel}
            onRefresh={props.onRefreshModels}
            onOpenSettings={props.onOpenSettings}
          />
          <button type="button" className="icon-button" title="New conversation" aria-label="New conversation" onClick={props.onNewThread}>
            <PlusLarge />
          </button>
          <button
            type="button"
            className="icon-button"
            title={`Hide the collaborator (${shortcut("\\")})`}
            aria-label="Hide collaborator"
            onClick={onCollapse}
          >
            <PanelRight />
          </button>
        </div>
      </header>

      <div className="thread-wrap">
        <div className="thread" ref={scroller} onScroll={(e) => measure(e.currentTarget)}>
          {!thread || thread.messages.length === 0 ? (
            <EmptyThread
              hasModel={props.hasModel}
              providers={props.providers}
              work={props.canAct ? props.work : "manual"}
              onSuggest={(text) => setPrefill({ text, nonce: Date.now() })}
              onOpenSettings={props.onOpenSettings}
              shortcut={shortcut}
            />
          ) : (
            thread.messages.map((message) =>
              message.role === "user" ? (
                <UserMessage key={message.id} message={message} onShowBlock={props.onShowBlock} />
              ) : (
                <AssistantMessage
                  key={message.id}
                  message={message}
                  thread={thread}
                  doc={doc}
                  numbered={props.numbered}
                  streaming={message.id === streamingMessageId}
                  isLast={message === last}
                  canRetry={props.hasModel && !streamingMessageId && !props.busyElsewhere}
                  pin={props.pins.get(message.id)}
                  lean={props.lean}
                  actions={props}
                />
              ),
            )
          )}
        </div>
        {behind && (
          <button
            type="button"
            className="jump-latest"
            aria-label="Scroll to the latest"
            title="Scroll to the latest"
            onClick={() => {
              pinned.current = true;
              scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior: "smooth" });
            }}
          >
            <ArrowDown />
          </button>
        )}
      </div>

      <Composer
        docId={props.doc.id}
        context={context}
        numbered={props.numbered}
        hasModel={props.hasModel}
        vision={props.vision}
        work={props.work}
        canAct={props.canAct}
        onSetWork={props.onSetWork}
        efforts={props.efforts}
        effort={props.effort}
        onSetEffort={props.onSetEffort}
        dropped={props.dropped}
        prefill={prefill}
        streaming={!!streamingMessageId}
        busyElsewhere={props.busyElsewhere}
        focusKey={props.focusKey}
        onSend={props.onSend}
        onStop={props.onStop}
        onSetContext={props.onSetContext}
        shortcut={shortcut}
      />
    </aside>
  );
}

function EmptyThread({
  hasModel,
  providers,
  work,
  onSuggest,
  onOpenSettings,
  shortcut,
}: {
  hasModel: boolean;
  providers: ProviderStatus[];
  /** How the collaborator will work: as chosen, if the model can act. */
  work: Work;
  onSuggest: (text: string) => void;
  onOpenSettings: () => void;
  shortcut: (keys: string) => string;
}) {
  if (!hasModel && providers.length > 0) {
    return (
      <div className="thread-empty">
        <h2 className="thread-empty__title">Connect a model to start</h2>
        <p>Sign in with ChatGPT to use your plan, or run a model on this computer with Ollama.</p>
        <ul className="thread-empty__providers">
          {providers.map((p) => (
            <li key={p.provider}>
              <span className={`dot${p.available ? " dot--on" : ""}`} />
              <span>{PROVIDER_LABELS[p.provider]}</span>
              <span className="thread-empty__state">{p.message ?? (p.available ? "Connected" : "Not connected")}</span>
            </li>
          ))}
        </ul>
        <button type="button" className="button button--primary button--small" onClick={onOpenSettings}>
          Open settings
        </button>
      </div>
    );
  }
  return (
    <div className="thread-empty">
      <h2 className="thread-empty__title">
        {work === "seminar" ? "Put a question to a seminar" : work === "auto" ? "Give the collaborator a task" : "Ask about this document"}
      </h2>
      <p>
        {work === "seminar"
          ? "The collaborator convenes a few members, each with its own objective, who work on the document at once. You can undo all of it."
          : work === "auto"
            ? "It edits the document, checks proofs in Lean and draws graphs. You can undo all of it."
            : `Select a step in your proof and press ${shortcut("L")} to ask about it, find gaps or challenge it. Nothing changes until you accept it.`}
      </p>
      {hasModel && (
        <div className="suggestions" aria-label="Suggestions">
          {SUGGESTIONS[work].map((text) => (
            <button key={text} type="button" className="suggestion" onClick={() => onSuggest(text)}>
              {text}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

const UserMessage = memo(function UserMessage({
  message,
  onShowBlock,
}: {
  message: ThreadMessage;
  onShowBlock: (blockId: string) => void;
}) {
  return (
    <section className="msg msg--user" aria-label={`You, at ${clockTime(message.createdAt)}`}>
      {message.context && (
        <button
          type="button"
          className="context-card"
          title="Show in the document"
          onClick={() => message.context?.blockId && onShowBlock(message.context.blockId)}
        >
          <span className="context-card__head">
            <span>{message.context.label}</span>
            {message.mode !== "ask" && <span className="context-card__mode">{MODE_LABELS[message.mode]}</span>}
          </span>
          <span className="context-card__body">
            <Markdown text={message.context.text} variant="context" />
          </span>
        </button>
      )}
      {message.attachments && message.attachments.length > 0 && <AttachmentList attachments={message.attachments} />}
      {message.content.trim() && (
        <div className="msg__question">
          <Markdown text={message.content} variant="question" />
        </div>
      )}
    </section>
  );
});

/** What a question was sent with: pictures as thumbnails, other files by name. */
function AttachmentList({ attachments }: { attachments: Attachment[] }) {
  const docId = useContext(MediaContext);
  const [open, setOpen] = useState<string | null>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);
  if (!docId) return null;
  return (
    <div className="attachments">
      {attachments.map((a, i) =>
        a.kind === "image" && a.images[0] ? (
          <button key={i} type="button" className="attachment attachment--image" title={a.name} onClick={() => setOpen(a.images[0])}>
            <img src={assetUrl(docId, a.images[0])} alt={a.name} />
          </button>
        ) : (
          <button
            key={i}
            type="button"
            className="attachment attachment--file"
            title={a.name}
            disabled={!a.images[0]}
            onClick={() => a.images[0] && setOpen(a.images[0])}
          >
            {a.images[0] ? <img src={assetUrl(docId, a.images[0])} alt="" /> : <ImportFile size={13} />}
            <span className="attachment__name">{a.name}</span>
            <span className="attachment__meta">{a.kind === "pdf" ? `${a.pages} ${a.pages === 1 ? "page" : "pages"}` : "text"}</span>
          </button>
        ),
      )}
      {open &&
        createPortal(
          <div className="dialog-backdrop lightbox" onClick={() => setOpen(null)}>
            <img src={assetUrl(docId, open)} alt="" />
          </div>,
          document.body,
        )}
    </div>
  );
}

function AssistantMessage({
  message,
  thread,
  doc,
  numbered,
  streaming,
  isLast,
  canRetry,
  pin,
  lean,
  actions,
}: {
  message: ThreadMessage;
  thread: Thread;
  doc: Doc;
  numbered: NumberedBlock[];
  streaming: boolean;
  isLast: boolean;
  canRetry: boolean;
  pin?: Pin;
  lean: LeanStatus | null;
  actions: CollaboratorActions;
}) {
  const [copied, setCopied] = useState(false);
  const agent = message.agent;
  const seminar = message.seminar;
  // Once complete, proposals move out of the prose into their own cards. Auto and Seminar
  // replies make their changes instead of proposing them.
  const acted = !!agent || !!seminar;
  const parts = streaming || acted ? null : splitProposals(message.content);
  const run = agent ?? seminar;
  const liveChanges = !!run && run.changes.length > 0 && !run.undone;
  const prose = parts && (parts.revision || parts.addition) ? parts.body : message.content;
  const inserted = message.insertedBlockId ? doc.blocks.find((b) => b.id === message.insertedBlockId) : undefined;
  const insertedPin = message.insertedBlockId ? numbered.find((n) => n.block.id === message.insertedBlockId)?.suggestionIndex : undefined;
  const leanProved = !!message.leanChecks?.some((c) => c.outcome === "proved" && message.content.includes(c.code));

  // The block the question was about, so a proof Lean accepts can mark it verified.
  const index = thread.messages.findIndex((m) => m.id === message.id);
  const asked = thread.messages
    .slice(0, index)
    .reverse()
    .find((m) => m.role === "user" && m.context?.blockId);
  const targetBlock = asked?.context?.blockId ? numbered.find((n) => n.block.id === asked.context?.blockId) : undefined;

  const leanFooter: CodeFooter = (language, code) =>
    language === "lean" || language === "lean4" ? (
      <LeanCheckPanel
        code={code}
        stored={message.leanChecks?.find((c) => c.code === code)}
        lean={lean}
        target={targetBlock && { label: targetBlock.label, verified: targetBlock.block.status === "verified" }}
        onChecked={(check) => actions.onLeanChecked(thread.id, message.id, check)}
        onMarkVerified={targetBlock && (() => actions.onMarkVerified(targetBlock.block.id))}
        onAskToFix={canRetry ? (text) => actions.onFollowUp("formalize", text) : undefined}
        onOpenSettings={actions.onOpenSettings}
      />
    ) : null;

  return (
    <section className={`msg msg--ai${streaming ? " is-streaming" : ""}${isLast ? " is-last" : ""}`}>
      <div className="msg__head">
        <span className="msg__author msg__author--ai">Collaborator</span>
        {/* A plain question goes without saying; an Auto or Seminar reply's effort is in its summary. */}
        {message.mode !== "ask" && <span className="msg__mode">{MODE_LABELS[message.mode]}</span>}
        {agent && (
          <span className="badge-auto" title="Auto: the collaborator worked on the document itself.">
            Auto
          </span>
        )}
        {seminar && (
          <span className="badge-auto" title="Seminar: members the collaborator convened worked on the document at the same time.">
            Seminar
          </span>
        )}
        <span className="msg__time" title={message.effort && !acted ? `${effortLabel(message.effort)} effort` : undefined}>
          {clockTime(message.createdAt)}
        </span>
        <span className="msg__spacer" />
        {leanProved ? (
          <span className="badge-lean" title="Lean accepted the formal proof in this reply. The prose around it is still model reasoning.">
            <Check size={11} />
            Lean checked
          </span>
        ) : (
          <span className="badge-unverified" title="Model reasoning. Nothing in this reply has been checked by Lean or by you.">
            Not verified
          </span>
        )}
      </div>

      {message.literature && <Sources literature={message.literature} bibliography={doc.bibliography} onAdd={actions.onAddReference} />}

      {message.reasoning && (
        <Reasoning
          text={message.reasoning}
          thinking={streaming && !message.content && !agent?.steps.length}
          seconds={message.thoughtSeconds}
        />
      )}

      {seminar ? (
        <SeminarView
          run={seminar}
          summary={message.content}
          doc={doc}
          model={message.model?.model}
          startedAt={message.createdAt}
          effort={message.effort}
          streaming={streaming}
          leanFooter={streaming ? undefined : leanFooter}
          onShowBlock={actions.onShowBlock}
          onUndo={() => actions.onUndoAgent(thread.id, message.id)}
        />
      ) : agent ? (
        <AgentTimeline
          run={agent}
          doc={doc}
          model={message.model?.model}
          startedAt={message.createdAt}
          effort={message.effort}
          streaming={streaming}
          leanFooter={streaming ? undefined : leanFooter}
          onShowBlock={actions.onShowBlock}
          onUndo={() => actions.onUndoAgent(thread.id, message.id)}
        />
      ) : message.content ? (
        prose && <Markdown text={prose} variant="ai" codeFooter={streaming ? undefined : leanFooter} />
      ) : (
        streaming &&
        !message.reasoning && (
          <div className="thinking">
            <Working>
              {message.mode === "gaps" ? "Reviewing" : "Thinking"} with {message.model?.model ?? "the model"}…
            </Working>
          </div>
        )
      )}

      {message.error && (
        <div className="msg__error" role="alert">
          {message.error}
        </div>
      )}

      {message.revision && !streaming && (
        <RevisionCard message={message} thread={thread} numbered={numbered} pin={pin} actions={actions} />
      )}

      {parts?.addition && !message.insertedBlockId && (
        <div className="revision addition">
          <div className="revision__head">
            <StatusGlyph suggested size={8} />
            <span className="revision__title">Proposed addition</span>
          </div>
          <div className="addition__body">
            <Markdown text={parts.addition} variant="suggestion" />
          </div>
          <div className="revision__actions">
            <button type="button" className="button button--primary button--small" onClick={() => actions.onInsertSuggestion(thread.id, message.id)}>
              Insert as suggestion
            </button>
            <span className="addition__hint">Nothing changes until you accept it in the document.</span>
          </div>
        </div>
      )}

      {message.insertedBlockId && (
        <div className="status-row">
          {inserted ? (
            <>
              {insertedPin && inserted.suggestion ? <span className="pin pin--suggestion pin--inline">{insertedPin}</span> : <StatusGlyph status="adopted" size={8} />}
              <span className="status-row__text">
                {inserted.suggestion ? "Inserted as a suggestion, waiting for your review." : "Adopted into the document."}
              </span>
              <button type="button" className="link-button" onClick={() => actions.onShowBlock(inserted.id)}>
                Show
              </button>
            </>
          ) : (
            <>
              <span className="status-row__text">Rejected. Nothing was added to the document.</span>
              <button type="button" className="link-button" onClick={() => actions.onInsertSuggestion(thread.id, message.id)}>
                Insert again
              </button>
            </>
          )}
        </div>
      )}

      {!streaming && (message.content || message.error || (isLast && canRetry && !liveChanges)) && (
        <div className="msg__actions">
          {message.content && !acted && !message.insertedBlockId && !parts?.addition && !message.revision && (
            <button type="button" className="text-button" onClick={() => actions.onInsertSuggestion(thread.id, message.id)}>
              Insert as suggestion
            </button>
          )}
          {message.content && (
            <button
              type="button"
              className="icon-button msg__action"
              aria-label={copied ? "Copied" : "Copy"}
              title={copied ? "Copied" : "Copy"}
              onClick={async () => {
                await navigator.clipboard.writeText(message.content);
                setCopied(true);
                window.setTimeout(() => setCopied(false), 1500);
              }}
            >
              {copied ? <Check /> : <Copy />}
            </button>
          )}
          {isLast && canRetry && !liveChanges && (
            <button type="button" className="icon-button msg__action" aria-label="Retry" title="Retry" onClick={() => actions.onRetry(thread.id)}>
              <Retry />
            </button>
          )}
        </div>
      )}
    </section>
  );
}

function RevisionCard({
  message,
  thread,
  numbered,
  pin,
  actions,
}: {
  message: ThreadMessage;
  thread: Thread;
  numbered: NumberedBlock[];
  pin?: Pin;
  actions: CollaboratorActions;
}) {
  const [compare, setCompare] = useState(true);
  const revision = message.revision!;
  const target = numbered.find((n) => n.block.id === revision.blockId);
  const label = target?.label ?? "the selection";
  // Preview the numbers the rewrite will carry once it is in the document.
  const proposed = numberEquations(revision.text, target?.numbers[0] ?? 1).text;

  if (revision.state !== "pending") {
    return (
      <div className="status-row">
        <span className={`dot${revision.state === "accepted" ? " dot--on" : ""}`} />
        <span className="status-row__text">
          {revision.state === "accepted" ? `Accepted. ${label} now reads as proposed.` : `Rejected. ${label} is left as written.`}
        </span>
        <button type="button" className="link-button" onClick={() => actions.onUndoRevision(thread.id, message.id)}>
          Undo
        </button>
      </div>
    );
  }

  return (
    <div className="revision">
      <div className="revision__head">
        {pin ? <span className="pin pin--finding pin--inline">{pin.n}</span> : null}
        <span className="revision__title">Proposed revision</span>
        <span className="revision__target">{label}</span>
      </div>
      {target ? (
        <div className="diff">
          {compare && (
            <div className="diff__row diff__row--original">
              <span className="diff__label">Current</span>
              <div className="diff__body">
                <Markdown text={target.text} variant="diff" normalized />
              </div>
            </div>
          )}
          <div className="diff__row diff__row--proposed">
            <span className="diff__label">Proposed</span>
            <div className="diff__body">
              <Markdown text={proposed} variant="diff" normalized />
            </div>
          </div>
        </div>
      ) : (
        <p className="status-row__text">The passage this revises is no longer in the document.</p>
      )}
      {target && (
        <div className="revision__actions">
          <button type="button" className="button button--primary button--small" onClick={() => actions.onAcceptRevision(thread.id, message.id)}>
            Accept
          </button>
          <button type="button" className="text-button" onClick={() => actions.onEditRevision(thread.id, message.id)}>
            Edit
          </button>
          <button type="button" className="text-button" onClick={() => actions.onRejectRevision(thread.id, message.id)}>
            Reject
          </button>
          <span className="msg__spacer" />
          <button type="button" className="text-button" aria-pressed={compare} onClick={() => setCompare((c) => !c)}>
            {compare ? "Hide current" : "Show current"}
          </button>
        </div>
      )}
    </div>
  );
}

interface PendingFile {
  id: number;
  name: string;
  attachment?: Attachment;
  error?: string;
}

function Composer({
  docId,
  context,
  numbered,
  hasModel,
  vision,
  work,
  canAct,
  onSetWork,
  efforts,
  effort,
  onSetEffort,
  dropped,
  prefill,
  streaming,
  busyElsewhere,
  focusKey,
  onSend,
  onStop,
  onSetContext,
  shortcut,
}: {
  docId: string;
  context: Context | null;
  numbered: NumberedBlock[];
  hasModel: boolean;
  vision: boolean;
  work: Work;
  canAct: boolean;
  onSetWork: (work: Work) => void;
  efforts: Effort[];
  effort: string | undefined;
  onSetEffort: (effort: string) => void;
  dropped: { files: File[]; nonce: number } | null;
  /** Text to put in the box, e.g. a suggestion picked in an empty thread. */
  prefill: { text: string; nonce: number } | null;
  streaming: boolean;
  busyElsewhere: boolean;
  focusKey: number;
  onSend: (mode: Mode, text: string, attachments: Attachment[]) => void;
  onStop: () => void;
  onSetContext: (context: Context | null) => void;
  shortcut: (keys: string) => string;
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  const addMenu = useMenu();
  const sendMenu = useMenu();

  useEffect(() => {
    if (focusKey > 0) input.current?.focus();
  }, [focusKey]);

  // Attachments belong to the document they were read into.
  useEffect(() => setFiles([]), [docId]);

  const attach = (list: File[]) => {
    for (const file of list) {
      const id = nextId.current++;
      setFiles((f) => [...f, { id, name: file.name || "Pasted image" }]);
      readAttachment(docId, file).then(
        (attachment) => setFiles((f) => f.map((p) => (p.id === id ? { ...p, attachment } : p))),
        (err) => setFiles((f) => f.map((p) => (p.id === id ? { ...p, error: errorMessage(err) } : p))),
      );
    }
    input.current?.focus();
  };

  const lastDrop = useRef(0);
  useEffect(() => {
    if (dropped && dropped.nonce !== lastDrop.current) {
      lastDrop.current = dropped.nonce;
      attach(dropped.files);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dropped]);

  useEffect(() => {
    if (!prefill) return;
    setText(prefill.text);
    input.current?.focus();
  }, [prefill]);

  const remove = (file: PendingFile) => {
    setFiles((f) => f.filter((p) => p.id !== file.id));
    for (const name of file.attachment?.images ?? []) void api.deleteAsset(docId, name).catch(() => {});
  };

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    const pasted = [...e.clipboardData.files];
    if (!pasted.length) return;
    e.preventDefault();
    attach(pasted);
  };

  const reading = files.some((f) => !f.attachment && !f.error);
  const ready = files.flatMap((f) => (f.attachment ? [f.attachment] : []));
  const blocked = !hasModel || streaming || busyElsewhere || reading;
  /** Something to ask about: a question, a step of the document or a file. */
  const subject = !!text.trim() || !!context || ready.length > 0;
  const send = (mode: Mode) => {
    if (blocked) return;
    if (mode === "ask" && !text.trim() && !ready.length) return;
    if (mode !== "ask" && !subject) return;
    onSend(mode, text, ready);
    setText("");
    setFiles([]);
  };
  const unseen = !vision && ready.some((a) => a.images.length > 0);

  const choices = numbered.filter((n) => !n.block.suggestion && n.block.source.trim());
  /** Works on the document on its own, in Auto or Seminar, and the model can. */
  const acts = work !== "manual" && canAct;

  return (
    <div className="composer-wrap">
      <div className={`composer${focused ? " is-focused" : ""}`}>
        {(context || files.length > 0) && (
          <div className="composer__attached">
            {context && (
              <span className="chip chip--context" title={`Asking about ${context.label}`}>
                <StatusGlyph size={7} status={numbered.find((n) => n.block.id === context.blockId)?.block.status} />
                <span className="chip__label">{context.label}</span>
                <button type="button" aria-label={`Stop asking about ${context.label}`} title="Remove" onClick={() => onSetContext(null)}>
                  <Close size={9} />
                </button>
              </span>
            )}
            {files.map((f) => (
              <span key={f.id} className={`file-chip${f.error ? " is-failed" : ""}${!f.attachment && !f.error ? " is-reading" : ""}`} title={f.error ?? f.name}>
                {f.attachment?.images[0] ? <img src={assetUrl(docId, f.attachment.images[0])} alt="" /> : <ImportFile size={12} />}
                <span className="file-chip__name">{f.name}</span>
                <span className="file-chip__meta">
                  {f.error ? "Couldn’t read" : !f.attachment ? "Reading…" : f.attachment.kind === "pdf" ? `${f.attachment.pages} pp.` : f.attachment.kind === "image" ? "Image" : "Text"}
                </span>
                <button type="button" aria-label={`Remove ${f.name}`} title="Remove" onClick={() => remove(f)}>
                  <Close size={9} />
                </button>
              </span>
            ))}
          </div>
        )}
        {work !== "manual" && hasModel && !canAct && (
          <p className="composer__warning">
            This model can’t use tools, so {work === "seminar" ? "Seminar" : "Auto"} works like Manual with it. Choose a ChatGPT model, or an Ollama model that supports tools, such as qwen3.
          </p>
        )}
        {unseen && <p className="composer__warning">This model can’t see images, so only the text Theoremis reads from these files is sent. Choose a vision model to show it the pictures.</p>}
        <AutoTextarea
          ref={input}
          className="composer__input"
          value={text}
          maxHeight={180}
          aria-label="Message the collaborator"
          placeholder={
            !hasModel
              ? "Connect a model in Settings to start"
              : busyElsewhere
                ? "Waiting for another reply to finish…"
                : acts && work === "seminar"
                  ? "Ask the seminar to prove, review or formalize…"
                  : acts
                    ? "Ask it to prove, fix, formalize or graph…"
                    : context
                      ? `Ask about ${context.label}…`
                      : "Ask a question or challenge a step…"
          }
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => setText(e.target.value)}
          onPaste={onPaste}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              send("ask");
            }
          }}
        />
        <div className="composer__bar">
          <div className="menu-anchor" ref={addMenu.ref}>
            <button
              type="button"
              className={`icon-button composer__add${addMenu.open ? " is-open" : ""}`}
              aria-haspopup="menu"
              aria-expanded={addMenu.open}
              aria-label="Add files or a step of the document"
              title="Add files or a step of the document"
              onClick={() => addMenu.setOpen((o) => !o)}
            >
              <PlusLarge />
            </button>
            {addMenu.open && (
              <div className="menu menu--up composer-menu context-menu" role="menu">
                <button
                  type="button"
                  role="menuitem"
                  className="menu__item"
                  onClick={() => {
                    addMenu.setOpen(false);
                    fileInput.current?.click();
                  }}
                >
                  <Paperclip />
                  <span>Attach images, PDFs or files…</span>
                </button>
                <div className="menu__divider" />
                <div className="menu__label">Ask about</div>
                {choices.length === 0 && <p className="menu__empty">Write something in the document first.</p>}
                <div className="context-menu__list">
                  {choices.map((n) => (
                    <button
                      key={n.block.id}
                      type="button"
                      role="menuitemradio"
                      aria-checked={context?.blockId === n.block.id}
                      className={`menu__item${context?.blockId === n.block.id ? " is-active" : ""}`}
                      onClick={() => {
                        onSetContext({ label: n.label, text: n.text, blockId: n.block.id });
                        addMenu.setOpen(false);
                        input.current?.focus();
                      }}
                    >
                      <StatusGlyph status={n.block.status} size={7} />
                      <span className="context-menu__label">{n.label}</span>
                    </button>
                  ))}
                </div>
              </div>
            )}
          </div>
          <WorkMenu work={work} onChange={onSetWork} />
          <EffortMenu efforts={efforts} value={effort} onChange={onSetEffort} />
          <span className="composer__spacer" />
          {streaming ? (
            <button type="button" className="send-button" aria-label="Stop" title="Stop" onClick={onStop}>
              <StopSquare size={12} />
            </button>
          ) : (
            <div className="send-group menu-anchor" ref={sendMenu.ref}>
              <button
                type="button"
                className={`icon-button composer__more${sendMenu.open ? " is-open" : ""}`}
                aria-haspopup="menu"
                aria-expanded={sendMenu.open}
                aria-label="More ways to ask"
                title="More ways to ask"
                disabled={!hasModel || busyElsewhere || reading || !subject}
                onClick={() => sendMenu.setOpen((o) => !o)}
              >
                <More />
              </button>
              <button
                type="button"
                className="send-button"
                aria-label="Send"
                title={`Send (${shortcut("↵")})`}
                disabled={blocked || (!text.trim() && !ready.length)}
                onClick={() => send("ask")}
              >
                <ArrowUp size={14} />
              </button>
              {sendMenu.open && (
                <div className="menu menu--up menu--right composer-menu" role="menu">
                  <div className="menu__label">Ask it to</div>
                  {COMPOSER_MODES.map((mode) => (
                    <button
                      key={mode}
                      type="button"
                      role="menuitem"
                      className="menu__item menu__item--described"
                      onClick={() => {
                        sendMenu.setOpen(false);
                        send(mode);
                      }}
                    >
                      <span className="menu__text">
                        <span className="menu__name">{MODE_LABELS[mode]}</span>
                        <span className="menu__note">{MODE_NOTES[mode]}</span>
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
          <input
            ref={fileInput}
            type="file"
            multiple
            hidden
            accept={ACCEPTED_FILES}
            onChange={(e) => {
              attach([...(e.target.files ?? [])]);
              e.target.value = "";
            }}
          />
        </div>
      </div>
      <p className="composer__note">Replies are model reasoning, not checked proofs.</p>
    </div>
  );
}

/** Manual, Auto or Seminar, chosen in the composer. */
function WorkMenu({ work, onChange }: { work: Work; onChange: (work: Work) => void }) {
  const { open, setOpen, ref } = useMenu();
  const current = WORKS.find((w) => w.work === work) ?? WORKS[0];
  return (
    <div className="menu-anchor" ref={ref}>
      <button
        type="button"
        className={`composer-select${open ? " is-open" : ""}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-label={`How the collaborator works: ${current.label}`}
        title={`${current.label}: ${current.note}`}
        onClick={() => setOpen((o) => !o)}
      >
        <span>{current.label}</span>
        <ChevronDown size={10} />
      </button>
      {open && (
        <div className="menu menu--up composer-menu" role="menu">
          <div className="menu__label">How the collaborator works</div>
          {WORKS.map((w) => {
            const active = w.work === work;
            return (
              <button
                key={w.work}
                type="button"
                role="menuitemradio"
                aria-checked={active}
                className={`menu__item menu__item--described${active ? " is-active" : ""}`}
                onClick={() => {
                  onChange(w.work);
                  setOpen(false);
                }}
              >
                <span className="menu__check">{active && <Check />}</span>
                <span className="menu__text">
                  <span className="menu__name">{w.label}</span>
                  <span className="menu__note">{w.note}</span>
                </span>
              </button>
            );
          })}
        </div>
      )}
    </div>
  );
}

/** The 48px rail shown when the collaborator is collapsed. */
export function CollaboratorRail({
  pins,
  onExpand,
  shortcut,
}: {
  pins: Pin[];
  onExpand: () => void;
  shortcut: (keys: string) => string;
}) {
  return (
    <aside className="panel-rail">
      <div className="panel-rail__top">
        <button type="button" className="icon-button" title={`Show the collaborator (${shortcut("\\")})`} aria-label="Show collaborator" onClick={onExpand}>
          <PanelRight />
        </button>
      </div>
      <div className="panel-rail__pins">
        <CollaboratorGlyph />
        {pins.map((pin) => (
          <button key={`${pin.kind}-${pin.n}`} type="button" className={`pin pin--${pin.kind} pin--inline`} onClick={onExpand}>
            {pin.n}
          </button>
        ))}
      </div>
    </aside>
  );
}
