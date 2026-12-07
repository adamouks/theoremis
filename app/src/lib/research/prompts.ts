// What the Chair, the specialists, the Council and the Synthesizer are told. Each agent gets the
// context its objective needs rather than everything: the request, its own blocks in full and
// the rest in outline, the findings most relevant to it with their statements whole, and the
// team's direction. Findings' statements are never shortened or reworded.

import { documentForAgent, object, type Handles } from "../agent";
import { numberBlocks } from "../doc";
import { effortGuidance } from "../effort";
import { notationForPrompt } from "../notation";
import { capped, HOUSE_RULES, WHOLE } from "../prompts";
import type { ChatMessage, Doc, ToolSpec } from "../types";
import type { BudgetLimits, BudgetSpent } from "./budget";
import { describeFinding, digest, findingHeading, STATUS_LABELS } from "./findings";
import { COUNCIL_ROLES, FAMILY_LABELS, RECRUITABLE, ROLES, type RoleFamily } from "./roles";
import type { Facilities } from "./tools";
import type { AgentInstance, CouncilPosition, CouncilSession, Finding, HelpRequest, ResearchAssessment } from "./types";

/** What every research agent works by. */
export const RESEARCH_RULES = `You are one agent of a research team in Theoremis, working on a mathematician's request. The team shares its results as findings (F1, F2, …), and the runtime, not any agent, decides where each finding stands:
- Record what you establish, find or rule out with record_finding: the exact statement with every hypothesis, and the evidence for it. Record failed approaches too, so nobody repeats them. Don't record a statement that is already there; cite findings by id.
- A finding becomes established only when an independent critical reviewer supports it with nothing open against it; verified only when Lean accepts it and a Statement Auditor confirms the formal statement says what it claims; disproved only when a counterexample to it is confirmed. Agreement, repetition and confidence change nothing.
- Evidence about finitely many cases is never a proof of a general claim: say "holds for n ≤ 1000", never "proved".
- Compute with the compute tool rather than by hand, and cite its id (C1). Never report a computation, a Lean check or a search you didn't run, and never present an unchecked step as checked.
- Never invent a reference, a theorem or a Mathlib name. Name a source you remember but didn't find as remembered, not found.
- An open problem stays open: report partial progress and its limits plainly.
- Work only toward your objective. Read the findings before redoing what another agent did. If a block changed since you read it, read it again before editing.
- When you're done, reply without calling a tool: a short report, at most six sentences, of what you did, what you recorded (by id), and what remains open.`;

/** For agents that change the document. */
const DOCUMENT_RULES = `When you change the document:
- Statuses: you may set open, tested (evidence only) or draft. Adopted and proved are the mathematician's judgments, and the runtime marks a block verified itself once its finding is formally verified.
- Keep the mathematician's notation and voice. Don't delete or rewrite material outside your objective. One block per paragraph, statement or proof.
- Check graph code with check_graph and a drawing with check_drawing before putting it in the document.
- Don't write "Proposed revision" or "Proposed addition" sections: make the change, and every change is recorded so the mathematician can undo it.

${HOUSE_RULES}`;

const LATEX_ONLY = "Write mathematics in LaTeX: $…$ inline, $$…$$ for display.";

/** The document as an agent first sees it: the whole when short, else its own blocks whole and the rest in outline. */
export function documentFor(doc: Doc, handles: Handles, focus: ReadonlySet<string>, budget = 9000): string {
  const whole = documentForAgent(doc, handles);
  if (whole.length <= budget) return `${capped(whole, WHOLE.tools)}${notationForPrompt(doc)}`;
  const lines = [`Title: ${doc.title.trim() || "(untitled)"}`, `Summary: ${doc.lede.trim() || "(none)"}`, "", "Blocks you weren't given are shown by their opening; read_blocks or read_document shows them whole.", ""];
  for (const n of numberBlocks(doc.blocks)) {
    const b = n.block;
    const standing = b.suggestion ? "a suggestion awaiting the mathematician's decision (leave it alone)" : b.status ? `status: ${b.status}` : "no status";
    const source = b.source.trim() || "(empty)";
    const shown = focus.has(b.id) || source.length <= 200 ? source : `${source.slice(0, 160).trimEnd()} …`;
    lines.push(`[${handles.of(b.id)}] ${n.label} — ${standing}`, shown, "");
  }
  return `${capped(lines.join("\n").trimEnd(), WHOLE.tools)}${notationForPrompt(doc)}`;
}

function facilityNotes(facilities: Facilities): string {
  const notes: string[] = [];
  if (!facilities.lean) notes.push("Lean and Mathlib aren't set up on this computer, so nothing can be checked formally in this session; say so where a formal check would matter.");
  if (!facilities.literature) notes.push("The literature search isn't available in this session.");
  return notes.join(" ");
}

// ---------------------------------------------------------------------------
// Specialists.

export interface AgentBrief {
  agent: AgentInstance;
  team: AgentInstance[];
  doc: Doc;
  handles: Handles;
  /** The mathematician's request, with its selection and attachments, as one text. */
  request: string;
  images: string[];
  findings: Finding[];
  direction: string[];
  facilities: Facilities;
  /** For a resumption: what it had done. */
  resume?: string;
  names: (id: string) => string;
}

export function agentMessages(b: AgentBrief): ChatMessage[] {
  const role = ROLES[b.agent.role];
  const writes = b.agent.tools.some((t) => t === "edit_block" || t === "insert_block" || t === "delete_block");
  const who = `You are ${b.agent.name}, the team's ${role.name}${b.agent.specialization ? `, with expertise in ${b.agent.specialization}` : ""}.`;
  const system = [who, role.instructions, RESEARCH_RULES, writes ? DOCUMENT_RULES : LATEX_ONLY, facilityNotes(b.facilities), effortGuidance(b.agent.effort)].filter(Boolean).join("\n\n");

  const others = b.team.filter((a) => a.id !== b.agent.id && a.recruitedBy !== "runtime");
  const deps = b.agent.dependsOn.map((id) => b.team.find((a) => a.id === id)).filter((a): a is AgentInstance => !!a);
  const focus = new Set(b.agent.blocks);
  const parts = [
    `The mathematician's request:\n${b.request}`,
    `Your objective: ${b.agent.objective}${b.agent.blocks.length ? `\nYour blocks: ${b.agent.blocks.map((id) => b.handles.of(id)).join(", ")}.` : ""}`,
    others.length ? `The rest of the team:\n${others.map((a) => `- ${a.name}${a.specialization ? ` (${a.specialization})` : ""}: ${a.objective} [${a.state}]`).join("\n")}` : "",
    deps.length ? `What the agents you were waiting for reported:\n${deps.map((a) => `- ${a.name}: ${a.report?.trim() || (a.error ? `failed: ${a.error}` : "(no report)")}`).join("\n")}` : "",
    b.direction.length ? `The Chair's direction:\n${b.direction.slice(-3).join("\n")}` : "",
    `Findings so far:\n${digest(b.findings, { role: b.agent.role, blocks: b.agent.blocks, maxChars: 7000, names: b.names })}`,
    `The document, as you begin:\n\n${documentFor(b.doc, b.handles, focus)}`,
    b.resume ? `You were stopped part-way and are resuming. What you had done:\n${b.resume}\nCarry on from there without repeating it.` : "",
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n"), ...(b.images.length ? { images: b.images } : {}) },
  ];
}


// ---------------------------------------------------------------------------
// The Chair.

const handle = { type: "string", description: "A block's handle, e.g. B3." };
const tiers = { type: "string", enum: ["light", "standard", "deep"], description: "How hard this objective is; it sets the agent's effort." };

export const PLAN_RESEARCH: ToolSpec = {
  name: "plan_research",
  description: "Assess the request and recruit the team for it. Call it once.",
  parameters: object(
    {
      assessment: object(
        {
          complexity: { type: "string", enum: ["routine", "moderate", "hard", "open"] },
          ambiguity: { type: "string", enum: ["low", "medium", "high"] },
          strategies: { type: "array", items: { type: "string" }, description: "Independent approaches worth trying." },
          expertise: { type: "array", items: { type: "string" }, description: "The subject expertise it needs." },
          computation: { type: "string", enum: ["none", "helpful", "essential"] },
          formal: { type: "string", enum: ["none", "helpful", "essential"], description: "Whether Lean would settle questions." },
          notes: { type: "string", description: "What is already established, and what the hard part is." },
        },
        ["complexity", "ambiguity", "strategies", "expertise", "computation", "formal", "notes"],
      ),
      agents: {
        type: "array",
        minItems: 1,
        items: object(
          {
            key: { type: "string", description: "A short name for it in this plan, e.g. p1, used in another agent's after." },
            role: { type: "string", enum: [...RECRUITABLE] },
            specialization: { type: "string", description: "Its mathematical expertise, when it matters, e.g. analytic number theory." },
            objective: { type: "string", description: "In one or two sentences: what it does, which the others don't." },
            blocks: { type: "array", items: handle },
            after: { type: "array", items: { type: "string" }, description: "Keys of agents whose results it needs first." },
            difficulty: tiers,
          },
          ["key", "role", "objective"],
        ),
      },
      council: { type: "boolean", description: "Ask the Research Council to deliberate on this plan before work starts." },
    },
    ["assessment", "agents"],
  ),
};

export const STEER_RESEARCH: ToolSpec = {
  name: "steer_research",
  description: "Steer the investigation: recruit, redirect, retire, suspend or resume agents, set what a finding must have, convene the Council, or conclude. Call it once.",
  parameters: object(
    {
      actions: {
        type: "array",
        items: object(
          {
            action: { type: "string", enum: ["recruit", "redirect", "retire", "suspend", "resume", "verify", "escalate", "conclude"] },
            role: { type: "string", enum: [...RECRUITABLE], description: "For recruit." },
            specialization: { type: "string" },
            objective: { type: "string", description: "For recruit and redirect." },
            agent: { type: "string", description: "The agent it concerns, by name, e.g. Prover 2." },
            blocks: { type: "array", items: handle },
            after: { type: "array", items: { type: "string" }, description: "For recruit: names of agents whose results it needs first." },
            difficulty: tiers,
            finding: { type: "string", description: "For verify: the finding, e.g. F2." },
            requirement: { type: "string", description: "For verify: what it must have before it is presented as settled." },
            why: { type: "string" },
          },
          ["action", "why"],
        ),
      },
      notes: { type: "string", description: "Direction for the team, which every agent sees." },
      answered: { type: "array", items: { type: "string" }, description: "Help requests this answers, by id (H1)." },
    },
    ["actions"],
  ),
};

function catalog(facilities: Facilities): string {
  const families = new Map<RoleFamily, string[]>();
  for (const id of RECRUITABLE) {
    const r = ROLES[id];
    const needs = [
      r.capabilities.lean === "required" ? (facilities.lean ? "needs Lean" : "unavailable: Lean isn't set up") : "",
      r.capabilities.literature === "required" ? (facilities.literature ? "needs the literature search" : "unavailable: no literature search") : "",
    ].filter(Boolean);
    const line = `- ${id}: ${r.description}${needs.length ? ` (${needs.join("; ")})` : ""}`;
    families.set(r.family, [...(families.get(r.family) ?? []), line]);
  }
  return [...families.entries()].map(([family, lines]) => `${FAMILY_LABELS[family]}:\n${lines.join("\n")}`).join("\n\n");
}

function budgetLine(limits: BudgetLimits, left: { requests: number; coordination: number; minutes: number }): string {
  return `Budget for this run: ${left.requests} of ${limits.requests} requests left (${left.coordination} of them for you and the Council), about ${Math.max(0, Math.round(left.minutes))} minutes, at most ${limits.concurrent} agents at once. An agent needs a few requests to do anything; a hard objective may need a dozen or more.`;
}

const PLAN_RULES = `Plan the investigation with plan_research:
- Recruit the smallest team that is sufficient now. A routine request needs one agent. A hard one may need many, but add agents later when results show the need rather than recruiting for every contingency. There is no fixed limit; the budget is the limit.
- Give each agent one objective the others don't share, a specialization when expertise matters, the blocks it concerns, and \`after\` when it needs another's result first (a Formalizer after a Prover; a Proof Auditor after both).
- Recruit several instances of one role only for genuinely different approaches, or for independent replication of a significant claim.
- Pair claims with review: a proof without a Skeptic or Proof Auditor stays merely proposed, and a Lean proof without a Statement Auditor isn't verified.
- Don't recruit roles marked unavailable.`;

export function chairPlanMessages(o: {
  conversation: ChatMessage[];
  doc: Doc;
  handles: Handles;
  facilities: Facilities;
  limits: BudgetLimits;
  left: { requests: number; coordination: number; minutes: number };
  effort?: string;
  council: boolean;
}): ChatMessage[] {
  const system = [
    ROLES.chair.instructions,
    PLAN_RULES,
    o.council ? "This session is in Council mode: the Research Council will deliberate on your plan before work starts, and review the results before the synthesis." : "",
    `The roles you can recruit:\n\n${catalog(o.facilities)}`,
    budgetLine(o.limits, o.left),
    facilityNotes(o.facilities),
    effortGuidance(o.effort),
    `The document:\n\n${capped(documentForAgent(o.doc, o.handles), WHOLE.omitted)}${notationForPrompt(o.doc)}`,
  ]
    .filter(Boolean)
    .join("\n\n");
  return [{ role: "system", content: system }, ...o.conversation];
}

const STEER_RULES = `Reassess with steer_research:
- Redirect an agent whose approach stalled, retire one whose objective is met or unproductive, recruit for a gap the findings reveal, and set requirements (verify) for significant claims.
- Answer help requests: recruit what they need, or note why not.
- Convene the Council (escalate) for conflicting conclusions, a significant claim, or an investigation that has stopped making progress.
- Conclude when the question is settled, when the evidence stopped improving, or when what's left isn't worth the budget. Don't keep the team busy for its own sake.
- Whatever you decide, truth is settled by evidence: proofs reviewed independently, Lean with audited statements, confirmed counterexamples. Never by how many agents agree.`;

export interface SteerState {
  request: string;
  agents: AgentInstance[];
  findings: Finding[];
  help: HelpRequest[];
  conflicts: Finding[];
  council?: CouncilSession;
  assessment?: ResearchAssessment;
  direction: string[];
  limits: BudgetLimits;
  left: { requests: number; coordination: number; minutes: number };
  /** Why the Chair is asked now. */
  reason: string;
  names: (id: string) => string;
}

export function chairSteerMessages(s: SteerState, facilities: Facilities, effort?: string): ChatMessage[] {
  const system = [ROLES.chair.instructions, STEER_RULES, `The roles you can recruit:\n\n${catalog(facilities)}`, budgetLine(s.limits, s.left), facilityNotes(facilities), effortGuidance(effort)]
    .filter(Boolean)
    .join("\n\n");
  const team = s.agents
    .filter((a) => a.recruitedBy !== "runtime")
    .map((a) => {
      const report = a.report?.trim() ? `\n  Reported: ${a.report.trim().slice(0, 700)}` : a.error ? `\n  Failed: ${a.error}` : "";
      return `- ${a.name} (${ROLES[a.role].name}${a.specialization ? `, ${a.specialization}` : ""}) [${a.state}${a.reason ? `: ${a.reason}` : ""}]: ${a.objective}${report}`;
    })
    .join("\n");
  const open = s.help.filter((h) => !h.answered);
  const parts = [
    `Why you are asked now: ${s.reason}`,
    `The mathematician's request:\n${s.request}`,
    s.assessment ? `Your assessment: ${s.assessment.complexity}, ambiguity ${s.assessment.ambiguity}. ${s.assessment.notes}` : "",
    `The team:\n${team || "(nobody yet)"}`,
    `Findings:\n${s.findings.length ? s.findings.map((f) => findingHeading(f, s.names)).join("\n") : "none yet"}`,
    s.conflicts.length ? `Conflicts:\n${s.conflicts.map((f) => describeFinding(f, s.names)).join("\n\n")}` : "",
    open.length ? `Help requested:\n${open.map((h) => `${h.id} from ${s.names(h.by)}: ${h.need}`).join("\n")}` : "",
    s.council ? `The Council's positions:\n${describePositions(s.council, s.names)}` : "",
    s.direction.length ? `Your earlier direction:\n${s.direction.slice(-3).join("\n")}` : "",
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

// ---------------------------------------------------------------------------
// The Council.

export const ADVISE: ToolSpec = {
  name: "advise",
  description: "Give the Council your position. Call it once, when you have formed it.",
  parameters: object(
    {
      assessment: { type: "string", description: "Your judgment of where the investigation stands, in a few sentences." },
      concerns: { type: "array", items: { type: "string" } },
      recommendations: {
        type: "array",
        items: object(
          {
            action: { type: "string", enum: ["continue", "recruit", "redirect", "retire", "verify", "conclude"] },
            role: { type: "string", enum: [...RECRUITABLE] },
            specialization: { type: "string" },
            objective: { type: "string" },
            agent: { type: "string", description: "The agent it concerns, by name." },
            finding: { type: "string" },
            requirement: { type: "string", description: "For verify: what the finding must have." },
            why: { type: "string" },
          },
          ["action", "why"],
        ),
      },
    },
    ["assessment", "concerns", "recommendations"],
  ),
};

const COUNCIL_RULES = `You sit on the Research Council, which advises the Chair. The Council deliberates; it never settles what is true by vote, and neither does anyone else: proofs reviewed independently, Lean with audited statements, confirmed counterexamples and reproducible computations take precedence over any number of opinions.
- Read the findings that matter (read_findings) before judging them.
- Give your position with advise: your assessment, your concerns, and concrete recommendations (recruit a role for an objective, redirect or retire an agent, set what a finding must have before it is presented as settled, continue, or conclude).
- Be brief and specific. Name findings and agents.`;

export function councilMessages(o: {
  member: AgentInstance;
  council: CouncilSession;
  round: "independent" | "review";
  request: string;
  assessment?: ResearchAssessment;
  agents: AgentInstance[];
  findings: Finding[];
  limits: BudgetLimits;
  spent: BudgetSpent;
  left: { requests: number; coordination: number; minutes: number };
  names: (id: string) => string;
  facilities: Facilities;
}): ChatMessage[] {
  const role = ROLES[o.member.role];
  const system = [`You are the ${role.name}.`, role.instructions, COUNCIL_RULES, LATEX_ONLY, facilityNotes(o.facilities), effortGuidance(o.member.effort)].filter(Boolean).join("\n\n");
  const team = o.agents
    .filter((a) => a.recruitedBy !== "runtime" && !COUNCIL_ROLES.includes(a.role))
    .map((a) => `- ${a.name} (${ROLES[a.role].name}) [${a.state}]: ${a.objective}${a.report ? `\n  Reported: ${a.report.trim().slice(0, 500)}` : ""}`)
    .join("\n");
  const others = o.council.positions.filter((p) => p.by !== o.member.id && p.round === "independent");
  const parts = [
    `The Council was convened because: ${o.council.trigger.detail}`,
    `The mathematician's request:\n${o.request}`,
    o.assessment ? `The Chair's assessment: ${o.assessment.complexity}, ambiguity ${o.assessment.ambiguity}; strategies: ${o.assessment.strategies.join("; ") || "none named"}. ${o.assessment.notes}` : "",
    `The team:\n${team || "(no agents yet)"}`,
    `Findings:\n${digest(o.findings, { role: o.member.role, maxChars: 8000, names: o.names })}`,
    budgetLine(o.limits, o.left),
    o.round === "review"
      ? `The other members' independent positions:\n${others.map((p) => `${o.names(p.by)}: ${describePosition(p)}`).join("\n\n")}\n\nReview them against the evidence. Where you now agree, say why; where you still disagree, say what would settle it. Then give your final position with advise.`
      : "Form your own position independently; you'll see the others' afterwards.",
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

export function describePosition(p: CouncilPosition): string {
  const concerns = p.concerns.length ? ` Concerns: ${p.concerns.join("; ")}.` : "";
  const recs = p.recommendations.map((r) => `${r.action}${r.role ? ` ${r.role}` : ""}${r.agent ? ` ${r.agent}` : ""}${r.finding ? ` ${r.finding}` : ""}${r.objective ? `: ${r.objective}` : ""}${r.requirement ? ` (requirement: ${r.requirement})` : ""} (${r.why})`);
  return `${p.assessment}${concerns}${recs.length ? ` Recommends: ${recs.join("; ")}.` : ""}`;
}

export function describePositions(council: CouncilSession, names: (id: string) => string): string {
  const latest = new Map<string, CouncilPosition>();
  for (const p of council.positions) latest.set(p.by, p);
  return [...latest.values()].map((p) => `${names(p.by)}: ${describePosition(p)}`).join("\n\n");
}

// ---------------------------------------------------------------------------
// The synthesis: the reply the mathematician reads.

const SYNTHESIS_RULES = `Write the reply to the mathematician from what the team found.
- Lead with the answer as far as the evidence supports it: what is formally verified, what is established informally, and what is only proposed or conjectured. Name each finding's standing exactly as the runtime gives it; never upgrade one.
- Say how each main claim was supported (an independent review, Lean with an audited statement, an exact computation, a source), and where the evidence is numerical only.
- Where findings conflict or an objection is open, say so and what would settle it.
- Say what changed in the document, by label, and what is still open, with the next steps worth taking.
- Be concise: the findings are listed beside your reply, so don't repeat them all. Cite them by id.`;

export function synthesisMessages(o: {
  request: string;
  findings: Finding[];
  agents: AgentInstance[];
  council: CouncilSession[];
  names: (id: string) => string;
  stop?: string;
  changed: string[];
  effort?: string;
  facilities: Facilities;
}): ChatMessage[] {
  const system = [ROLES.synthesizer.instructions, SYNTHESIS_RULES, HOUSE_RULES.split("\n")[0], facilityNotes(o.facilities), effortGuidance(o.effort)].filter(Boolean).join("\n\n");
  const reports = o.agents
    .filter((a) => a.recruitedBy !== "runtime" && !COUNCIL_ROLES.includes(a.role))
    .map((a) => `- ${a.name} [${a.state}${a.reason ? `: ${a.reason}` : ""}]: ${a.objective}\n  ${a.report?.trim() || (a.error ? `Failed: ${a.error}` : "(no report)")}`)
    .join("\n");
  const settled = o.findings.filter((f) => f.status === "verified" || f.status === "established" || f.significant || f.status === "disproved");
  const rest = o.findings.filter((f) => !settled.includes(f));
  let budget = 18000;
  const full: string[] = [];
  for (const f of [...settled, ...rest]) {
    const text = describeFinding(f, o.names);
    if (text.length <= budget) {
      full.push(text);
      budget -= text.length;
    } else full.push(findingHeading(f, o.names));
  }
  const councils = o.council.filter((c) => c.positions.length).map((c) => `Council on ${c.trigger.detail}:\n${describePositions(c, o.names)}${c.outcome ? `\nOutcome: ${c.outcome}` : ""}`);
  const parts = [
    `The mathematician's request:\n${o.request}`,
    o.stop ? `The session stopped early: ${o.stop}` : "",
    `What each agent reported:\n${reports || "(nobody worked)"}`,
    `The findings, with their standing:\n${full.join("\n\n") || "No findings were recorded."}`,
    councils.length ? councils.join("\n\n") : "",
    o.changed.length ? `Changes to the document:\n${o.changed.map((c) => `- ${c}`).join("\n")}` : "The document wasn't changed.",
    `Standing, for reference: ${Object.values(STATUS_LABELS).join(", ")}.`,
  ].filter(Boolean);
  return [
    { role: "system", content: system },
    { role: "user", content: parts.join("\n\n") },
  ];
}

