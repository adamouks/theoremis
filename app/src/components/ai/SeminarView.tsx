// A Seminar reply: who the chair convened, each member's objective in its own words, what it is
// doing now and what it reported, then the chair's summary. Each member keeps its own colour, so
// its steps and report can be told apart from the others'.

import { useMemo, useState } from "react";
import { effortLabel } from "../../lib/effort";
import type { AgentStep, Doc, Paper, SeminarMember, SeminarRun } from "../../lib/types";
import { ChevronDown, Retry } from "../Icons";
import { Markdown, type CodeFooter } from "../Markdown";
import { AgentAvatar, roleOfMember } from "./AgentAvatar";
import { elapsed, StepRow, WORKING } from "./AgentTimeline";
import { ToolContext } from "./ToolViews";
import { toolWork, Working } from "./Working";

/** How many colours members are told apart by (`--member-1` … in styles.css), in the order the chair convened them. */
const MEMBER_COLOURS = 4;

/** The tool a run is waiting on, if any. */
export function pendingTool(steps: AgentStep[] | undefined) {
  const last = steps?.[steps.length - 1];
  return last?.kind === "tool" && last.pending ? last : undefined;
}

const STATUS: Record<SeminarMember["status"], string> = {
  waiting: "Waiting its turn",
  working: "Working",
  done: "Done",
  stopped: "Stopped",
  failed: "Failed",
};

export function SeminarView({
  run,
  summary,
  doc,
  model,
  startedAt,
  effort,
  streaming,
  leanFooter,
  onShowBlock,
  onUndo,
  onAddReference,
}: {
  run: SeminarRun;
  /** The chair's summary: the reply's content. */
  summary: string;
  doc: Doc;
  model?: string;
  startedAt: number;
  effort?: string;
  streaming: boolean;
  leanFooter?: CodeFooter;
  onShowBlock: (blockId: string) => void;
  onUndo: () => void;
  /** Adds a paper a search found to the references; resolves to its key. */
  onAddReference: (paper: Paper) => Promise<string>;
}) {
  const scope = useMemo(
    () => ({ changes: run.changes, undone: !!run.undone, bibliography: doc.bibliography, onAddReference }),
    [run.changes, run.undone, doc.bibliography, onAddReference],
  );
  const changes = run.changes.length;
  const steps = run.members.reduce((n, m) => n + m.steps.filter((s) => s.kind === "tool").length, 0);
  const members = run.members.length;

  return (
    <ToolContext.Provider value={scope}>
      <div className={`agent seminar${run.undone ? " is-undone" : ""}`}>
        {run.status === "convening" && streaming && (
          <div className="agent-working">
            <Working kind="convening">Convening a seminar with {model ?? "the model"}…</Working>
          </div>
        )}
        {members > 0 && (
          <ol className="seminar-members" aria-label="The seminar">
            {run.members.map((member, i) => (
              <MemberCard key={member.id} member={member} index={i} live={streaming} doc={doc} onShowBlock={onShowBlock} />
            ))}
          </ol>
        )}
        {run.status === "summing" && streaming && !summary && (
          <div className="agent-working">
            <Working kind="summing">Summing up the seminar…</Working>
          </div>
        )}
        {summary && (
          <div className="seminar-summary">
            <Markdown text={summary} variant="ai" codeFooter={leanFooter} />
          </div>
        )}
        {!streaming && (
          <div className="agent-summary">
            <span className="agent-summary__text">
              {run.status === "stopped" ? "Stopped. " : run.status === "failed" ? "Stopped by an error. " : ""}
              {run.undone
                ? `${changes} ${changes === 1 ? "change" : "changes"} undone.`
                : changes
                  ? `${changes} ${changes === 1 ? "change" : "changes"} to the document.`
                  : "Nothing in the document changed."}
            </span>
            {changes > 0 && !run.undone && (
              <button type="button" className="text-button" onClick={onUndo}>
                <Retry />
                Undo {changes === 1 ? "it" : "all"}
              </button>
            )}
            {run.finishedAt && (
              <span className="agent-summary__meta">
                {[
                  `Worked for ${elapsed(run.finishedAt - startedAt)}`,
                  members > 0 && `${members} ${members === 1 ? "member" : "members"}`,
                  steps > 0 && `${steps} ${steps === 1 ? "step" : "steps"}`,
                  effort && `${effortLabel(effort).toLowerCase()} effort`,
                ]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            )}
          </div>
        )}
      </div>
    </ToolContext.Provider>
  );
}

function MemberCard({
  member,
  index,
  live,
  doc,
  onShowBlock,
}: {
  member: SeminarMember;
  /** Its place in the order the chair convened them, which gives it its colour. */
  index: number;
  /** Whether the seminar is still running. */
  live: boolean;
  doc: Doc;
  onShowBlock: (blockId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const working = member.status === "working";
  const tint = `var(--member-${(index % MEMBER_COLOURS) + 1})`;
  const tools = member.steps.filter((s): s is Extract<AgentStep, { kind: "tool" }> => s.kind === "tool");
  const pending = pendingTool(member.steps);
  const last = member.steps[member.steps.length - 1];
  const done = !!member.finishedAt;
  const ran = member.startedAt && member.finishedAt ? elapsed(member.finishedAt - member.startedAt) : undefined;

  return (
    <li className={`seminar-member is-${member.status}`} style={{ ["--tint" as string]: tint }}>
      {/* Hops while it works, looks about while it waits its turn, and holds still once done. */}
      <AgentAvatar role={roleOfMember(member.role)} size={26} state={live ? (working ? "working" : member.status === "waiting" ? "queued" : member.status === "failed" ? "failed" : "completed") : member.status === "failed" ? "failed" : "completed"} still={!live} />
      <div className="seminar-member__main">
        <div className="seminar-member__head">
          <span className="seminar-member__role">{member.role}</span>
          <span className="seminar-member__status">
            {[STATUS[member.status], member.changed > 0 && `${member.changed} ${member.changed === 1 ? "change" : "changes"}`, ran]
              .filter(Boolean)
              .join(", ")}
          </span>
        </div>
        <p className="seminar-member__objective">{member.objective}</p>
        {working && (
          <div className="seminar-member__now" aria-live="polite">
            <Working kind={pending ? toolWork(pending.name) : last?.kind === "text" ? "working" : "thinking"}>
              {pending ? `${WORKING[pending.name] ?? "Working"}…` : last?.kind === "text" ? "Writing to the chair…" : "Thinking…"}
            </Working>
          </div>
        )}
        {member.report && done && (
          <div className="seminar-member__report">
            <Markdown text={member.report} variant="note" />
          </div>
        )}
        {member.error && <p className="seminar-member__error">{member.error}</p>}
        {tools.length > 0 && (
          <>
            <button type="button" className="agent-step__more seminar-member__more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
              {open ? "Hide work" : `Show work (${tools.length} ${tools.length === 1 ? "step" : "steps"})`}
              <ChevronDown size={9} />
            </button>
            <div className={`agent-step__detail${open ? " is-open" : ""}`} aria-hidden={!open}>
              <div>
                {open && (
                  <ol className="agent-steps seminar-member__steps">
                    {tools.map((step, at) => (
                      <StepRow key={`${step.id}:${at}`} step={step} doc={doc} onShowBlock={onShowBlock} />
                    ))}
                  </ol>
                )}
              </div>
            </div>
          </>
        )}
      </div>
    </li>
  );
}
