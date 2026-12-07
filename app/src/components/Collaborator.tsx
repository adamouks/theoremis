import { memo, useEffect, useRef, useState, type ClipboardEvent } from "react";
import { api, assetUrl, errorMessage } from "../lib/api";
import { readAttachment } from "../lib/attachments";
import { SHOWN_AS_IS } from "../lib/media";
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
import { AgentAvatar } from "./ai/AgentAvatar";
import type { RoleId } from "../lib/research/roles";
import { AgentTimeline } from "./ai/AgentTimeline";
import { AttachmentTile, SentAttachments } from "./ai/Attachments";
import { EffortMenu } from "./ai/EffortMenu";
import { Reasoning } from "./ai/Reasoning";
import { ResearchView } from "./ai/ResearchView";
import { SeminarView } from "./ai/SeminarView";
import { Sources } from "./ai/Sources";
import { Working } from "./ai/Working";
import { AutoTextarea } from "./AutoTextarea";
import { LiveContext } from "./Drawing";
import type { Pin } from "./Block";
import { ArrowDown, ArrowUp, Check, ChevronDown, Close, Copy, More, PanelRight, Paperclip, PlusLarge, Retry, StatusGlyph, StopSquare } from "./Icons";
import { LeanCheckPanel } from "./LeanCheck";
import { Markdown, type CodeFooter } from "./Markdown";
import { ModelPicker } from "./ModelPicker";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuHint,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  MenuText,
} from "./ui/dropdown-menu";
import { Tip } from "./ui/tooltip";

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
  council: ["Is the main theorem true as stated?", "Find the strongest route to a proof", "Decide whether this argument can be repaired", "Test this conjecture and settle what you can"],
};

/** The ways the collaborator works, as the composer offers them. */
const WORKS: { work: Work; label: string; note: string }[] = [
  { work: "manual", label: "Manual", note: "Proposes changes. Nothing changes until you accept them." },
  { work: "auto", label: "Auto", note: "Edits the document, checks proofs in Lean and draws graphs. You can undo all of it." },
  { work: "seminar", label: "Seminar", note: "A Chair recruits the team the problem needs and adjusts it as findings come in. You can undo all of it." },
  { work: "council", label: "Council", note: "As Seminar, with senior advisers who weigh the strategy independently and step in on conflicts. Costs more." },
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
  /** Takes back everything an Auto, Seminar or Council reply changed. */
  onUndoAgent: (threadId: string, messageId: string) => void;
  /** Picks up a Seminar or Council session that stopped, from its checkpoint. */
  onContinueResearch: (threadId: string, messageId: string) => void;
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
  const [threadsOpen, setThreadsOpen] = useState(false);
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

  useEffect(() => {
    pinned.current = true;
    setThreadsOpen(false);
  }, [thread?.id, doc.id]);

  const threads = [...doc.threads].sort((a, b) => b.updatedAt - a.updatedAt);
  const last = thread?.messages[thread.messages.length - 1];

  return (
    <aside className="panel" aria-label="Collaborator">
      <header className="panel-header">
        <div className="panel-title">
          <span className="panel-title__name">Collaborator</span>
          {(thread || threads.length > 0) && (
            <DropdownMenu open={threadsOpen} onOpenChange={setThreadsOpen}>
              <DropdownMenuTrigger asChild disabled={threads.length === 0}>
                <button type="button" className="thread-switch panel-title__thread">
                  <span>{thread?.title ?? "New conversation"}</span>
                  {threads.length > 0 && <ChevronDown size={10} />}
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="thread-menu">
                <DropdownMenuLabel>Conversations about this document</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={thread?.id ?? ""} onValueChange={props.onSelectThread}>
                  {threads.map((t) => (
                    <DropdownMenuRadioItem key={t.id} value={t.id}>
                      <span className="thread-menu__title">{t.title}</span>
                      <DropdownMenuHint>{timeAgo(t.updatedAt)}</DropdownMenuHint>
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          )}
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
          <Tip content="New conversation">
            <Button variant="ghost" size="icon-sm" aria-label="New conversation" onClick={props.onNewThread}>
              <PlusLarge />
            </Button>
          </Tip>
          <Tip content="Hide the collaborator" shortcut={shortcut("\\")} align="end">
            <Button variant="ghost" size="icon-sm" aria-label="Hide collaborator" onClick={onCollapse}>
              <PanelRight />
            </Button>
          </Tip>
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
      />
    </aside>
  );
}

/** Who a team might hold, to show before it starts: what a Seminar often recruits, and the Council. */
const TEAM_FACES: Partial<Record<Work, RoleId[]>> = {
  seminar: ["prover", "skeptic", "formalizer"],
  council: ["research-director", "chief-skeptic", "chief-verifier"],
};

const EMPTY_TITLES: Record<Work, string> = {
  manual: "Ask about this document",
  auto: "Give the collaborator a task",
  seminar: "Put a question to a seminar",
  council: "Put a question to the Council",
};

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
        <div className="thread-empty__agents">
          <AgentAvatar role="generalist" size={56} state="asleep" playful />
        </div>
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
      {/* Who will answer: the collaborator, or a few of those a team might hold. */}
      <div className="thread-empty__agents">
        {TEAM_FACES[work] ? (
          TEAM_FACES[work].map((role) => <AgentAvatar key={role} role={role} size={44} playful />)
        ) : (
          <AgentAvatar role="generalist" size={56} playful />
        )}
      </div>
      <h2 className="thread-empty__title">{EMPTY_TITLES[work]}</h2>
      <p>
        {work === "council"
          ? "A Chair recruits a team, and the Research Council weighs the strategy independently before it starts and whenever findings conflict. Claims are settled by evidence, not by vote."
          : work === "seminar"
            ? "A Chair recruits the specialists the problem needs, as few as will do, and changes the team as findings come in. You can undo all of it."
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
      {message.attachments && message.attachments.length > 0 && <SentAttachments attachments={message.attachments} />}
      {message.content.trim() && (
        <div className="msg__question">
          <Markdown text={message.content} variant="question" />
        </div>
      )}
    </section>
  );
});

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
  const research = message.research;
  // Once complete, proposals move out of the prose into their own cards. Auto, Seminar and
  // Council replies make their changes instead of proposing them.
  const acted = !!agent || !!seminar || !!research;
  const parts = streaming || acted ? null : splitProposals(message.content);
  const run = agent ?? seminar ?? research;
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
        {/* The collaborator moves only while it works on this reply. */}
        <AgentAvatar role="generalist" size={24} state={streaming ? "working" : "idle"} still={!streaming} />
        <span className="msg__author">Collaborator</span>
        {/* A plain question goes without saying; an Auto or Seminar reply's effort is in its summary. */}
        {message.mode !== "ask" && <span className="msg__mode">{MODE_LABELS[message.mode]}</span>}
        {agent && (
          <Badge variant="secondary" title="Auto: the collaborator worked on the document itself.">
            Auto
          </Badge>
        )}
        {seminar && (
          <Badge variant="secondary" title="Seminar: members the collaborator convened worked on the document at the same time.">
            Seminar
          </Badge>
        )}
        {research && (
          <Badge
            variant="secondary"
            title={
              research.mode === "council"
                ? "Council: a team the Chair recruited worked on the document, and the Research Council deliberated over its strategy."
                : "Seminar: a team the Chair recruited worked on the document."
            }
          >
            {research.mode === "council" ? "Council" : "Seminar"}
          </Badge>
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
          <Badge variant="outline" className="badge-unverified" title="Model reasoning. Nothing in this reply has been checked by Lean or by you.">
            Not verified
          </Badge>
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

      {/* A drawing still arriving shows as one being drawn, not as a broken one. */}
      <LiveContext.Provider value={streaming}>
        {research ? (
          <ResearchView
            session={research}
            summary={message.content}
            doc={doc}
            streaming={streaming}
            leanFooter={streaming ? undefined : leanFooter}
            onShowBlock={actions.onShowBlock}
            onUndo={() => actions.onUndoAgent(thread.id, message.id)}
            onContinue={isLast && canRetry ? () => actions.onContinueResearch(thread.id, message.id) : undefined}
            onAddReference={actions.onAddReference}
          />
        ) : seminar ? (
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
            onAddReference={actions.onAddReference}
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
            onAddReference={actions.onAddReference}
          />
        ) : message.content ? (
          prose && <Markdown text={prose} variant="ai" codeFooter={streaming ? undefined : leanFooter} />
        ) : (
          streaming &&
          !message.reasoning && (
            <div className="thinking">
              <Working kind="thinking">
                {message.mode === "gaps" ? "Reviewing" : "Thinking"} with {message.model?.model ?? "the model"}…
              </Working>
            </div>
          )
        )}
      </LiveContext.Provider>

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
            <Tip content={copied ? "Copied" : "Copy"}>
              <Button
                variant="ghost"
                size="icon-sm"
                className="msg__action"
                aria-label={copied ? "Copied" : "Copy"}
                onClick={async () => {
                  await navigator.clipboard.writeText(message.content);
                  setCopied(true);
                  window.setTimeout(() => setCopied(false), 1500);
                }}
              >
                {copied ? <Check /> : <Copy />}
              </Button>
            </Tip>
          )}
          {isLast && canRetry && !liveChanges && (
            <Tip content="Retry">
              <Button variant="ghost" size="icon-sm" className="msg__action" aria-label="Retry" onClick={() => actions.onRetry(thread.id)}>
                <Retry />
              </Button>
            </Tip>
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

function releasePreviews(files: PendingFile[], urls: Set<string>) {
  for (const f of files) {
    if (!f.preview) continue;
    URL.revokeObjectURL(f.preview);
    urls.delete(f.preview);
  }
}

interface PendingFile {
  id: number;
  name: string;
  /** A picture, shown from the file itself while it is read. */
  preview?: string;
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
}) {
  const [text, setText] = useState("");
  const [focused, setFocused] = useState(false);
  const [files, setFiles] = useState<PendingFile[]>([]);
  const input = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const nextId = useRef(0);
  /** A step was just chosen to ask about, so the question box takes the focus back. */
  const askAbout = useRef(false);

  useEffect(() => {
    if (focusKey > 0) input.current?.focus();
  }, [focusKey]);

  // A picture's thumbnail is drawn from the file itself until it is sent or removed.
  const previews = useRef(new Set<string>());
  const release = (gone: PendingFile[]) => releasePreviews(gone, previews.current);
  useEffect(() => {
    const urls = previews.current;
    return () => urls.forEach((url) => URL.revokeObjectURL(url));
  }, []);

  // Attachments belong to the document they were read into.
  const filesNow = useRef(files);
  filesNow.current = files;
  useEffect(() => {
    releasePreviews(filesNow.current, previews.current);
    setFiles([]);
  }, [docId]);

  const attach = (list: File[]) => {
    for (const file of list) {
      const id = nextId.current++;
      // Pictures the app can show as they are; others (HEIC, TIFF) are shown once converted.
      const preview = SHOWN_AS_IS.test(file.type) ? URL.createObjectURL(file) : undefined;
      if (preview) previews.current.add(preview);
      setFiles((f) => [...f, { id, name: file.name || "Pasted image", preview }]);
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
    release([file]);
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
    release(files);
    setFiles([]);
  };
  const unseen = !vision && ready.some((a) => a.images.length > 0);

  const choices = numbered.filter((n) => !n.block.suggestion && n.block.source.trim());
  /** Works on the document on its own, in Auto, Seminar or Council, and the model can. */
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
            {files.length > 0 && (
              <div className="composer__files">
                {files.map((f) => (
                  <AttachmentTile
                    key={f.id}
                    file={{
                      name: f.name,
                      picture: !!f.preview || f.attachment?.kind === "image",
                      kind: f.attachment?.kind,
                      images: f.preview ? [f.preview] : (f.attachment?.images ?? []).map((name) => assetUrl(docId, name)),
                      text: f.attachment?.text,
                      pages: f.attachment?.pages,
                      reading: !f.attachment && !f.error,
                      error: f.error,
                    }}
                    onRemove={() => remove(f)}
                  />
                ))}
              </div>
            )}
          </div>
        )}
        {work !== "manual" && hasModel && !canAct && (
          <p className="composer__warning">
            This model can’t use tools, so {WORKS.find((w) => w.work === work)?.label ?? "Auto"} works like Manual with it. Choose a ChatGPT model, or an Ollama model that supports tools, such as qwen3.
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
                : acts && work === "council"
                  ? "Put a question or a conjecture to the Council…"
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
          <DropdownMenu>
            <Tip content="Add files or a step of the document" side="top" align="start">
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" className="composer__add" aria-label="Add files or a step of the document">
                  <PlusLarge />
                </Button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent
              side="top"
              align="start"
              className="composer-menu context-menu"
              onCloseAutoFocus={(e) => {
                // Back to writing the question once a step is chosen.
                if (!askAbout.current) return;
                askAbout.current = false;
                e.preventDefault();
                input.current?.focus();
              }}
            >
              <DropdownMenuItem onSelect={() => fileInput.current?.click()}>
                <Paperclip />
                Attach images, PDFs or files…
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuLabel>Ask about</DropdownMenuLabel>
              {choices.length === 0 && <p className="ui-menu__empty">Write something in the document first.</p>}
              <DropdownMenuRadioGroup
                className="context-menu__list"
                value={context?.blockId ?? ""}
                onValueChange={(id) => {
                  const n = choices.find((c) => c.block.id === id);
                  if (!n) return;
                  askAbout.current = true;
                  onSetContext({ label: n.label, text: n.text, blockId: n.block.id });
                }}
              >
                {choices.map((n) => (
                  <DropdownMenuRadioItem key={n.block.id} value={n.block.id}>
                    <StatusGlyph status={n.block.status} size={7} />
                    <span className="context-menu__label">{n.label}</span>
                  </DropdownMenuRadioItem>
                ))}
              </DropdownMenuRadioGroup>
            </DropdownMenuContent>
          </DropdownMenu>
          <WorkMenu work={work} onChange={onSetWork} />
          <EffortMenu efforts={efforts} value={effort} onChange={onSetEffort} />
          <span className="composer__spacer" />
          {streaming ? (
            <Tip content="Stop" side="top" align="end">
              <button type="button" className="send-button" aria-label="Stop" onClick={onStop}>
                <StopSquare size={12} />
              </button>
            </Tip>
          ) : (
            <div className="send-group">
              <DropdownMenu>
                <Tip content="More ways to ask" side="top">
                  <DropdownMenuTrigger asChild disabled={!hasModel || busyElsewhere || reading || !subject}>
                    <Button variant="ghost" size="icon-sm" className="composer__more" aria-label="More ways to ask">
                      <More />
                    </Button>
                  </DropdownMenuTrigger>
                </Tip>
                <DropdownMenuContent side="top" align="end" className="composer-menu">
                  <DropdownMenuLabel>Ask it to</DropdownMenuLabel>
                  {COMPOSER_MODES.map((mode) => (
                    <DropdownMenuItem key={mode} onSelect={() => send(mode)}>
                      <MenuText name={MODE_LABELS[mode]} note={MODE_NOTES[mode]} />
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
              <Tip content="Send" shortcut="↵" side="top" align="end">
                <button type="button" className="send-button" aria-label="Send" disabled={blocked || (!text.trim() && !ready.length)} onClick={() => send("ask")}>
                  <ArrowUp size={14} />
                </button>
              </Tip>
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

/** Manual, Auto, Seminar or Council, chosen in the composer. */
function WorkMenu({ work, onChange }: { work: Work; onChange: (work: Work) => void }) {
  const current = WORKS.find((w) => w.work === work) ?? WORKS[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button type="button" className="composer-select" aria-label={`How the collaborator works: ${current.label}`}>
          <span>{current.label}</span>
          <ChevronDown size={10} />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align="start" className="composer-menu">
        <DropdownMenuLabel>How the collaborator works</DropdownMenuLabel>
        <DropdownMenuRadioGroup value={current.work} onValueChange={(value) => onChange(value as Work)}>
          {WORKS.map((w) => (
            <DropdownMenuRadioItem key={w.work} value={w.work}>
              <MenuText name={w.label} note={w.note} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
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
    <aside className="panel-rail" aria-label="Collaborator">
      <div className="panel-rail__top">
        <Tip content="Show the collaborator" shortcut={shortcut("\\")} side="left">
          <Button variant="ghost" size="icon-sm" aria-label="Show collaborator" onClick={onExpand}>
            <PanelRight />
          </Button>
        </Tip>
      </div>
      <div className="panel-rail__pins">
        <AgentAvatar role="generalist" size={22} still />
        {pins.map((pin) => (
          <button key={`${pin.kind}-${pin.n}`} type="button" className={`pin pin--${pin.kind} pin--inline`} onClick={onExpand}>
            {pin.n}
          </button>
        ))}
      </div>
    </aside>
  );
}
