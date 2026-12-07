// A Seminar or Council reply: the research session behind it. Who the Chair recruited and why,
// each agent's role, expertise, objective, model, effort and state; the findings by standing,
// with who recorded them and the evidence; the Council's deliberations; what the session spent
// and why it stopped; then the synthesis. Concise at a glance, with the detail a click away.

import { useMemo, useState } from "react";
import { effortLabel } from "../../lib/effort";
import { describePositions } from "../../lib/research/describe";
import { COUNCIL_ROLES, ROLES } from "../../lib/research/roles";
import { LIVE_STAGES, STATUS_LABELS, STATUS_ORDER, type AgentInstance, type CouncilSession, type Finding, type FindingAssessment, type FindingStatus, type ResearchSession } from "../../lib/research/types";
import type { Doc, LeanOutcome, Paper } from "../../lib/types";
import { formatTokens, tokenSplit } from "../../lib/usage";
import { ChevronDown, Retry } from "../Icons";
import { Markdown, type CodeFooter } from "../Markdown";
import { AgentAvatar, type AvatarState } from "./AgentAvatar";
import { elapsed, StepRow, WORKING, type ToolStep } from "./AgentTimeline";
import { pendingTool } from "./SeminarView";
import { ToolContext } from "./ToolViews";
import { toolWork, Working } from "./Working";

const STATE_LABELS: Record<AgentInstance["state"], string> = {
  queued: "Queued",
  waiting: "Waiting on others",
  working: "Working",
  suspended: "Suspended",
  completed: "Done",
  failed: "Failed",
  retired: "Retired",
  cancelled: "Not started",
};

const STAGE_WORK: Partial<Record<ResearchSession["stage"], string>> = {
  assessing: "The Chair is assessing the request and recruiting…",
  deliberating: "The Council is deliberating…",
  synthesizing: "Writing up what the team found…",
};

function avatarState(agent: AgentInstance, live: boolean): AvatarState {
  if (!live) return agent.state === "failed" ? "failed" : agent.state === "retired" || agent.state === "cancelled" ? "retired" : agent.state === "suspended" ? "suspended" : "completed";
  switch (agent.state) {
    case "working":
      return "working";
    case "queued":
      return "queued";
    case "waiting":
      return "waiting";
    case "suspended":
      return "suspended";
    case "failed":
      return "failed";
    case "retired":
    case "cancelled":
      return "retired";
    default:
      return "completed";
  }
}

export function ResearchView({
  session,
  summary,
  doc,
  streaming,
  leanFooter,
  onShowBlock,
  onUndo,
  onContinue,
  onAddReference,
}: {
  session: ResearchSession;
  /** The synthesis: the reply's content. */
  summary: string;
  doc: Doc;
  /** Whether this session is running now. */
  streaming: boolean;
  leanFooter?: CodeFooter;
  onShowBlock: (blockId: string) => void;
  onUndo: () => void;
  onContinue?: () => void;
  onAddReference: (paper: Paper) => Promise<string>;
}) {
  const scope = useMemo(
    () => ({ changes: session.changes, undone: !!session.undone, bibliography: doc.bibliography, onAddReference }),
    [session.changes, session.undone, doc.bibliography, onAddReference],
  );
  const names = useMemo(() => new Map(session.agents.map((a) => [a.id, a.name])), [session.agents]);
  const nameOf = (id: string) => names.get(id) ?? "an agent";
  // A session that says it is running but isn't was interrupted when the app closed.
  const interrupted = !streaming && LIVE_STAGES.has(session.stage);
  // The team is the Chair and whoever it recruited; the Council's members and the Synthesizer are the runtime's.
  const councilMembers = session.agents.filter((a) => a.recruitedBy === "runtime" && COUNCIL_ROLES.includes(a.role));
  const team = session.agents.filter((a) => a.recruitedBy !== "runtime" || a.role === "chair");
  const changes = session.changes.length;
  const resumable = !session.undone && !streaming && (interrupted || session.stage === "stopped" || session.stage === "suspended");
  const stageWork = streaming ? STAGE_WORK[session.stage] : undefined;
  const findingList = session.findings.length > 0 && <FindingList findings={session.findings} nameOf={nameOf} onShowBlock={onShowBlock} />;

  return (
    <ToolContext.Provider value={scope}>
      <div className={`agent seminar research${session.undone ? " is-undone" : ""}`}>
        {session.assessment && (
          <p className="research-assessment">
            <span className="research-label">Assessment</span> {session.assessment.complexity}
            {session.assessment.ambiguity !== "low" && `, ambiguity ${session.assessment.ambiguity}`}
            {session.assessment.expertise.length > 0 && ` · needs ${session.assessment.expertise.join(", ")}`}
            {session.assessment.notes && <span className="research-assessment__notes"> {session.assessment.notes}</span>}
          </p>
        )}

        {/* Once written, the answer comes first, then the findings it rests on, then who did
            what. While the team works, the team comes first. */}
        {summary && (
          <div className="seminar-summary">
            <Markdown text={summary} variant="ai" codeFooter={leanFooter} />
          </div>
        )}

        {summary && findingList}

        {team.length > 0 && (
          <ol className="seminar-members" aria-label="The team">
            {team.map((agent) => (
              <AgentRow key={agent.id} agent={agent} live={streaming} doc={doc} nameOf={nameOf} onShowBlock={onShowBlock} />
            ))}
          </ol>
        )}

        {stageWork && (
          <div className="agent-working">
            <Working kind={session.stage === "synthesizing" ? "summing" : "convening"}>{stageWork}</Working>
          </div>
        )}

        {session.council.length > 0 && <CouncilList sessions={session.council} members={councilMembers} live={streaming} nameOf={nameOf} />}

        {!summary && findingList}

        {session.events.length > 0 && <Activity session={session} nameOf={nameOf} />}

        {!streaming && (
          <div className="agent-summary research-footer">
            <span className="agent-summary__text">
              {interrupted
                ? "The app closed while this session ran. "
                : session.stop && session.stop.kind !== "completed"
                  ? `${session.stop.kind === "user" ? "You stopped it" : "Stopped early"}. ${session.stop.kind === "user" ? "" : `${session.stop.detail} `}`
                  : ""}
              {session.undone
                ? `${changes} ${changes === 1 ? "change" : "changes"} undone.`
                : changes
                  ? `${changes} ${changes === 1 ? "change" : "changes"} to the document.`
                  : "Nothing in the document changed."}
            </span>
            {resumable && onContinue && (
              <button type="button" className="text-button" onClick={onContinue}>
                Continue
              </button>
            )}
            {changes > 0 && !session.undone && (
              <button type="button" className="text-button" onClick={onUndo}>
                <Retry />
                Undo {changes === 1 ? "it" : "all"}
              </button>
            )}
          </div>
        )}
        <BudgetLine session={session} live={streaming} />
      </div>
    </ToolContext.Provider>
  );
}

function AgentRow({ agent, live, doc, nameOf, onShowBlock }: { agent: AgentInstance; live: boolean; doc: Doc; nameOf: (id: string) => string; onShowBlock: (blockId: string) => void }) {
  const [open, setOpen] = useState(false);
  const role = ROLES[agent.role];
  const working = agent.state === "working" && live;
  const tools = agent.steps.filter((s): s is ToolStep => s.kind === "tool");
  const pending = pendingTool(agent.steps);
  const last = agent.steps[agent.steps.length - 1];
  const ran = agent.startedAt && agent.finishedAt ? elapsed(agent.finishedAt - agent.startedAt) : undefined;
  const numbered = /\d$/.test(agent.name) || agent.name !== role.name;
  const deps = agent.dependsOn.map(nameOf);
  const tokens = tokenSplit(agent.usage);
  const detail = [
    `${agent.model.model}${agent.effort ? `, ${effortLabel(agent.effort).toLowerCase()} effort` : ""}`,
    agent.routing,
    agent.usage.requests > 0 && `${agent.usage.requests} ${agent.usage.requests === 1 ? "request" : "requests"}`,
    tokens.reported > 0 && `${formatTokens(tokens.reported)} tokens`,
    tokens.estimated > 0 && `about ${formatTokens(tokens.estimated)} tokens (estimated)`,
    agent.rounds > 0 && `${agent.rounds} of ${agent.allocation.rounds} rounds`,
  ].filter(Boolean);

  return (
    <li className={`seminar-member research-agent is-${agent.state}`}>
      {/* While the session runs, every face moves as its agent's state has it, queued and waiting
          ones looking about; once it ends, they all hold still. */}
      <AgentAvatar role={agent.role} size={26} state={avatarState(agent, live)} still={!live} label={`${agent.name}, ${role.name}`} />
      <div className="seminar-member__main">
        <div className="seminar-member__head">
          <span className="seminar-member__role">{agent.name}</span>
          {numbered && <span className="research-agent__role">{role.name}</span>}
          {agent.specialization && <span className="research-agent__field">{agent.specialization}</span>}
          <span className="seminar-member__status">
            {[STATE_LABELS[agent.state], agent.changed > 0 && `${agent.changed} ${agent.changed === 1 ? "change" : "changes"}`, ran].filter(Boolean).join(", ")}
          </span>
        </div>
        <p className="seminar-member__objective">
          {agent.objective}
          {deps.length > 0 && <span className="research-agent__after"> After {deps.join(", ")}.</span>}
        </p>
        {agent.reason && !working && <p className="research-agent__reason">{agent.reason}</p>}
        {working && (
          <div className="seminar-member__now" aria-live="polite">
            <Working kind={pending ? toolWork(pending.name) : last?.kind === "text" ? "working" : "thinking"}>
              {pending ? `${WORKING[pending.name] ?? "Working"}…` : last?.kind === "text" ? "Writing its report…" : "Thinking…"}
            </Working>
          </div>
        )}
        {agent.report && !working && (
          <div className="seminar-member__report">
            <Markdown text={agent.report} variant="note" />
          </div>
        )}
        {agent.error && <p className="seminar-member__error">{agent.error}</p>}
        <button type="button" className="agent-step__more seminar-member__more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? "Hide details" : tools.length ? `Details and work (${tools.length} ${tools.length === 1 ? "step" : "steps"})` : "Details"}
          <ChevronDown size={9} />
        </button>
        <div className={`agent-step__detail${open ? " is-open" : ""}`} aria-hidden={!open}>
          <div>
            {open && (
              <>
                <p className="research-agent__detail">{detail.join("; ")}.</p>
                {tools.length > 0 && (
                  <ol className="agent-steps seminar-member__steps">
                    {tools.map((step, at) => (
                      <StepRow key={`${step.id}:${at}`} step={step} doc={doc} onShowBlock={onShowBlock} />
                    ))}
                  </ol>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}

const KIND_LABELS: Record<Finding["kind"], string> = {
  result: "A result",
  lemma: "A lemma",
  proof: "A proof",
  conjecture: "A conjecture",
  counterexample: "A counterexample",
  definition: "A definition",
  assumption: "An assumption",
  computation: "A computation",
  formal: "A formalization",
  literature: "A source",
  strategy: "A strategy",
  "failed-approach": "A failed approach",
  question: "A question",
};

const GROUPS: { title: string; statuses: FindingStatus[] }[] = [
  { title: "Verified formally", statuses: ["verified"] },
  { title: "Established informally", statuses: ["established"] },
  { title: "Proposed, not yet reviewed", statuses: ["proposed", "conjectured"] },
  { title: "Challenged", statuses: ["challenged"] },
  { title: "Disproved", statuses: ["disproved"] },
];

function FindingList({ findings, nameOf, onShowBlock }: { findings: Finding[]; nameOf: (id: string) => string; onShowBlock: (blockId: string) => void }) {
  const counts = STATUS_ORDER.map((s) => [s, findings.filter((f) => f.status === s).length] as const).filter(([, n]) => n > 0);
  return (
    <section className="research-findings" aria-label="Findings">
      <h3 className="research-heading">
        Findings <span className="research-heading__counts">{counts.map(([s, n]) => `${n} ${STATUS_LABELS[s].toLowerCase()}`).join(", ")}</span>
      </h3>
      {GROUPS.map((group) => {
        const list = findings.filter((f) => group.statuses.includes(f.status));
        if (!list.length) return null;
        return (
          <div key={group.title} className="research-findings__group">
            <h4 className="research-findings__title">{group.title}</h4>
            <ul>
              {list.map((f) => (
                <FindingRow key={f.id} finding={f} nameOf={nameOf} onShowBlock={onShowBlock} />
              ))}
            </ul>
          </div>
        );
      })}
    </section>
  );
}

const STANCES: Record<FindingAssessment["stance"], string> = {
  supports: "supports it",
  challenges: "challenges it",
  refutes: "says it is false",
  resolves: "answers an objection",
};

function FindingRow({ finding: f, nameOf, onShowBlock }: { finding: Finding; nameOf: (id: string) => string; onShowBlock: (blockId: string) => void }) {
  const [open, setOpen] = useState(false);
  const latest = f.history[f.history.length - 1];
  const why = latest?.status === f.status ? latest.why : undefined;
  const blocks = f.blocks.length;
  return (
    <li className={`research-finding is-${f.status}`}>
      <button type="button" className="research-finding__head" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <span className="research-finding__id">{f.id}</span>
        <span className="research-finding__title">{f.title}</span>
        <span className="research-finding__meta">{nameOf(f.by)}</span>
        <ChevronDown size={9} />
      </button>
      {open && (
        <div className="research-finding__body">
          <Markdown text={f.statement} variant="note" />
          <p className="research-finding__line">
            {KIND_LABELS[f.kind]} recorded by {nameOf(f.by)}
            {f.about ? `, about ${f.about}` : ""}
            {f.dependsOn.length ? `, resting on ${f.dependsOn.join(", ")}` : ""}
            {f.significant ? ". Marked as a main result, so it gets the strongest review" : ""}.{" "}
            {STATUS_LABELS[f.status]}.{why ? ` ${why}.` : ""}
          </p>
          {f.evidence && <Markdown text={`Evidence offered by ${nameOf(f.by)}: ${f.evidence}`} variant="note" />}
          {f.corroborations.map((c, i) => (
            <Markdown key={i} text={`${nameOf(c.by)} recorded it too: ${c.evidence}`} variant="note" />
          ))}
          {f.assessments.map((a) => (
            <div key={a.id} className={`research-finding__assessment is-${a.stance}${a.resolvedBy ? " is-resolved" : ""}`}>
              <Markdown
                text={`${nameOf(a.by)} ${STANCES[a.stance]}${a.resolvedBy ? ` (answered; ${nameOf(a.resolvedBy.by)} resolved it)` : ""}. ${a.argument}${a.evidence ? ` Evidence: ${a.evidence.ref}, ${a.evidence.summary}.` : ""}`}
                variant="note"
              />
            </div>
          ))}
          {f.formal && (
            <p className="research-finding__line">
              Lean, run by {nameOf(f.formal.by)}: {LEAN_OUTCOMES[f.formal.outcome]}
              {f.formal.extraAxioms.length ? `, resting on ${f.formal.extraAxioms.join(", ")}` : ""}.{" "}
              {f.formal.audit
                ? `${nameOf(f.formal.audit.by)} found the Lean statement ${f.formal.audit.faithful ? "faithful" : "not faithful"} to the claim.`
                : "Nobody has audited the Lean statement against the claim yet."}
            </p>
          )}
          {f.requirement && <p className="research-finding__line">Before it is presented as settled: {f.requirement}</p>}
          {blocks > 0 && (
            <p className="research-finding__line">
              <button type="button" className="text-button" onClick={() => onShowBlock(f.blocks[0])}>
                Show it in the document
              </button>
            </p>
          )}
        </div>
      )}
    </li>
  );
}

const LEAN_OUTCOMES: Record<LeanOutcome, string> = {
  proved: "accepted it",
  incomplete: "accepted it only with sorry",
  failed: "rejected it",
};

const COUNCIL_STATUS: Record<CouncilSession["status"], string> = {
  deliberating: "Interrupted",
  reviewing: "Interrupted",
  deciding: "Advice given",
  done: "Done",
  stopped: "Stopped",
  failed: "Couldn't finish",
};

function CouncilList({ sessions, members, live, nameOf }: { sessions: CouncilSession[]; members: AgentInstance[]; live: boolean; nameOf: (id: string) => string }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <section className="research-council" aria-label="The Research Council">
      <h3 className="research-heading">Research Council</h3>
      <ul>
        {sessions.map((c) => {
          const seated = members.filter((m) => c.members.includes(m.id));
          const deliberating = live && (c.status === "deliberating" || c.status === "reviewing");
          return (
            <li key={c.id} className={`research-council__session is-${c.status}`}>
              <button type="button" className="research-finding__head" aria-expanded={open === c.id} onClick={() => setOpen((o) => (o === c.id ? null : c.id))}>
                <span className="research-council__faces">
                  {seated.map((m) => (
                    <AgentAvatar key={m.id} role={m.role} size={18} state={deliberating && m.state === "working" ? "working" : "completed"} still={!deliberating} label={m.name} />
                  ))}
                </span>
                <span className="research-finding__title">{c.trigger.detail}</span>
                <span className="research-finding__meta">{deliberating ? (c.status === "reviewing" ? "Reviewing each other's positions" : "Forming positions independently") : COUNCIL_STATUS[c.status]}</span>
                <ChevronDown size={9} />
              </button>
              {open === c.id && (
                <div className="research-finding__body">
                  {c.positions.length ? <Markdown text={describePositions(c, nameOf)} variant="note" /> : <p className="research-finding__line">No positions yet.</p>}
                  {c.outcome && <p className="research-finding__line">Outcome: {c.outcome}</p>}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Activity({ session, nameOf }: { session: ResearchSession; nameOf: (id: string) => string }) {
  const [open, setOpen] = useState(false);
  const shown = session.events.slice(-60);
  return (
    <div className="research-activity">
      <button type="button" className="agent-step__more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {open ? "Hide activity" : `Activity (${session.events.length})`}
        <ChevronDown size={9} />
      </button>
      {open && (
        <ol className="research-activity__list">
          {shown.map((e, i) => (
            <li key={`${e.at}:${i}`} className={`is-${e.kind}`}>
              <span className="research-activity__time">{elapsed(Math.max(1000, e.at - session.startedAt))}</span> {e.agent && !e.text.startsWith(nameOf(e.agent)) ? `${nameOf(e.agent)}: ` : ""}
              {e.text}
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** What the session spent against its limits, said plainly: counts the provider gave apart from estimates. */
function BudgetLine({ session, live }: { session: ResearchSession; live: boolean }) {
  const { limits, spent, usage } = session;
  const run = session.thisRun ?? spent;
  const tokens = tokenSplit(usage);
  const council = session.agents.filter((a) => COUNCIL_ROLES.includes(a.role)).reduce((n, a) => n + a.usage.requests, 0);
  const parts = [
    `${session.runs > 1 ? `${run.requests} of this run's ${limits.requests} requests (${spent.requests} over ${session.runs} runs)` : `${spent.requests} of ${limits.requests} requests`}${council > 0 ? `, ${council} of them by the Council` : ""}`,
    tokens.reported > 0 && `${formatTokens(tokens.reported)} tokens as the provider counted them${limits.tokens ? ` (limit ${formatTokens(limits.tokens)})` : ""}`,
    tokens.estimated > 0 && `about ${formatTokens(tokens.estimated)} more, estimated where it gave no count`,
    spent.toolCalls > 0 && `${spent.toolCalls} tool calls`,
    `${elapsed(Math.max(1000, run.ms))} of ${Math.round(limits.ms / 60_000)} minutes`,
  ].filter((p): p is string => !!p);
  const said = `Used ${parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}` : parts[0]}.${usage.retries > 0 ? ` ${usage.retries} ${usage.retries === 1 ? "request was" : "requests were"} retried after a transient failure.` : ""}`;
  const used = Math.min(1, run.requests / Math.max(1, limits.requests));
  return (
    <div className="research-budget" aria-label="What the session spent">
      <div className="research-budget__bar" role="meter" aria-valuemin={0} aria-valuemax={limits.requests} aria-valuenow={Math.min(run.requests, limits.requests)} aria-label="Requests used in this run">
        <span style={{ width: `${used * 100}%` }} className={live ? "is-live" : undefined} />
      </div>
      <span className="research-budget__text">{said}</span>
    </div>
  );
}
