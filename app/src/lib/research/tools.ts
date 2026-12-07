// The tools of a research session: the Auto tools that read and change the document, and the
// runtime's own, through which agents share findings, cite evidence the runtime itself
// recorded, audit formal statements, compute exactly and ask the Chair for help. An agent gets
// only its role's tools, and only those this computer can run.

import { errorMessage } from "../api";
import { AGENT_TOOLS, describeCheck, object, remember, runTool, type AgentEnv, type Handles, type ToolOutcome } from "../agent";
import { numberBlocks } from "../doc";
import type { LeanCheck, StoredLeanCheck, ToolCall, ToolSpec } from "../types";
import { compute, ComputeError, readComputeRequest } from "./compute";
import { describeFinding, findingHeading, FINDING_KINDS, Findings, STATUS_LABELS, type Author } from "./findings";
import { ROLES, type RoleId, type ToolName } from "./roles";
import type { AgentInstance, CheckedEvidence, EvidenceRecord, FindingKind } from "./types";

const handle = { type: "string", description: "A block's handle, e.g. B3." };
const findingRef = { type: "string", description: "A finding's id, e.g. F2." };

const RESEARCH_TOOLS: ToolSpec[] = [
  {
    name: "read_blocks",
    description: "Read some blocks of the document as they are now, by handle: cheaper than read_document when you need only a few.",
    parameters: object({ blocks: { type: "array", items: handle, description: "Handles, e.g. [\"B2\", \"B5\"]." } }, ["blocks"]),
  },
  {
    name: "read_findings",
    description:
      "Read the team's findings in full: statements, evidence, assessments and Lean checks. Give ids to read those (and what they rest on), or filter by status or kind; with nothing, lists every finding by heading.",
    parameters: object({
      ids: { type: "array", items: findingRef },
      status: { type: "string", enum: ["conjectured", "proposed", "challenged", "disproved", "established", "verified"] },
      kind: { type: "string", enum: [...FINDING_KINDS] },
    }),
  },
  {
    name: "record_finding",
    description:
      "Record a finding for the team: a result, lemma, proof, conjecture, counterexample, definition, assumption, computation, literature fact, strategy, failed approach or open question. Write the statement exactly, as it should be checked; it is never rewritten. Its standing starts as proposed (conjectured for a conjecture) and changes only by independent review, Lean, or a confirmed counterexample.",
    parameters: object(
      {
        kind: { type: "string", enum: [...FINDING_KINDS] },
        title: { type: "string", description: "A few words naming it." },
        statement: { type: "string", description: "The exact claim, in LaTeX where it has mathematics, with every hypothesis." },
        evidence: {
          type: "string",
          description: "What supports it: the argument or proof sketch, the computation (cite it as C1), the Lean check (L1), the source. Say what wasn't checked.",
        },
        depends_on: { type: "array", items: findingRef, description: "Findings it relies on." },
        about: { ...findingRef, description: "The finding it concerns: a proof of F2, a counterexample to F3." },
        blocks: { type: "array", items: handle, description: "Blocks it concerns." },
        significant: { type: "boolean", description: "A main or surprising result, which gets the strictest review." },
      },
      ["kind", "title", "statement", "evidence"],
    ),
  },
  {
    name: "assess_finding",
    description:
      "Assess a finding: support it after checking it yourself, challenge a step or assumption, refute it, or resolve an objection (yours, or as an auditor or adjudicator). Cite evidence the session recorded: a Lean check (L1), a computation (C2) or a finding (F3). An independent critical review establishes a finding; your support of your own finding changes nothing.",
    parameters: object(
      {
        finding: findingRef,
        stance: { type: "string", enum: ["supports", "challenges", "refutes", "resolves"] },
        argument: { type: "string", description: "Why: the step checked, the gap, the counterexample, the answer to the objection." },
        evidence: { type: "string", description: "L1, C2 or F3, if a recorded check, computation or finding bears on it." },
      },
      ["finding", "stance", "argument"],
    ),
  },
  {
    name: "audit_statement",
    description:
      "Give your verdict on whether a finding's Lean theorem states exactly what the finding claims, clause by clause. Only a faithful verdict from someone other than whoever ran the check lets Lean's acceptance make the finding formally verified.",
    parameters: object(
      {
        finding: findingRef,
        faithful: { type: "boolean" },
        reasons: { type: "string", description: "Clause by clause: quantifiers, domains, coercions, edge cases, hypotheses." },
      },
      ["finding", "faithful", "reasons"],
    ),
  },
  {
    name: "request_help",
    description: "Ask the Chair for help you can't give yourself: another specialist, a check by someone independent, a decision. The Chair decides at its next reassessment; carry on meanwhile.",
    parameters: object({ need: { type: "string", description: "What you need and why, in a sentence or two." } }, ["need"]),
  },
  {
    name: "compute",
    description: `Compute exactly instead of by hand. Expressions use LaTeX or plain notation, single-letter variables (subscripts allowed), implicit multiplication, \\sum, \\prod, \\binom, gcd, lcm, mod, floor. Exact rational arithmetic where possible, double precision otherwise (the answer says which).
- evaluate: {"op": "evaluate", "expression": "\\\\sum_{k=1}^{n} k^3", "where": {"n": 20}}
- table: {"op": "table", "expressions": ["2^n - 1"], "variable": "n", "from": 1, "to": 30}
- check a claim over integer cases: {"op": "check", "claim": "2^n > n^2", "ranges": {"n": [5, 1000]}} (at most 20,000 cases; evidence, never proof)
- factor or is_prime: {"op": "factor", "n": "600851475143"}
Cite a computation's id (C1, C2, …) as evidence.`,
    parameters: {
      type: "object",
      properties: {
        op: { type: "string", enum: ["evaluate", "table", "check", "factor", "is_prime"] },
        expression: { type: "string" },
        expressions: { type: "array", items: { type: "string" } },
        claim: { type: "string" },
        variable: { type: "string" },
        from: { type: "integer" },
        to: { type: "integer" },
        ranges: { type: "object", description: "Variable → [from, to], integers.", additionalProperties: { type: "array", items: { type: "integer" } } },
        where: { type: "object", description: "Variable → value: an integer, a fraction \"2/3\" or a decimal.", additionalProperties: { type: ["number", "string"] } },
        n: { type: "string", description: "An integer, as digits." },
      },
      required: ["op"],
      additionalProperties: false,
    },
  },
];

/** check_lean in a research session: the verdict attaches to a finding, never straight to a block. */
const RESEARCH_CHECK_LEAN: ToolSpec = {
  name: "check_lean",
  description:
    "Check a complete Lean 4 file against Mathlib on the mathematician's computer and get Lean's verdict and errors. Start with `import Mathlib` and state results as named theorems; `#check` looks up Mathlib names. Files that run programs (#eval, IO, macros, custom syntax) are refused. Give `finding` to attach the verdict to it: once Lean accepts it and a Statement Auditor confirms the theorem says exactly what the finding claims, the finding is formally verified. Never weaken a statement to get it accepted.",
  parameters: object({ code: { type: "string", description: "The whole Lean file." }, finding: findingRef }, ["code"]),
};

const SPECS = new Map<string, ToolSpec>([...AGENT_TOOLS.map((t) => [t.name, t] as const), ...RESEARCH_TOOLS.map((t) => [t.name, t] as const)]);

/** What this computer can do for a session. */
export interface Facilities {
  lean: boolean;
  literature: boolean;
}

/** A role's tools that can run here, in the registry's order. */
export function toolNamesFor(role: RoleId, facilities: Facilities): ToolName[] {
  return ROLES[role].tools.filter((name) => {
    if (name === "check_lean") return facilities.lean;
    if (name === "search_literature" || name === "add_reference") return facilities.literature;
    return true;
  });
}

/** The specs to send for `names`. The Generalist keeps Auto's own check_lean. */
export function specsFor(role: RoleId, names: readonly ToolName[]): ToolSpec[] {
  return names.map((name) => (name === "check_lean" && role !== "generalist" ? RESEARCH_CHECK_LEAN : SPECS.get(name)!)).filter(Boolean);
}

export function toolSpec(name: string): ToolSpec | undefined {
  return name === "check_lean" ? RESEARCH_CHECK_LEAN : SPECS.get(name);
}

/** What the research tools act on. */
export interface ResearchToolContext {
  agent: AgentInstance;
  env: AgentEnv;
  handles: Handles;
  findings: Findings;
  evidence: EvidenceRecord[];
  /** An agent's name by id, for what others are shown. */
  names: (agentId: string) => string;
  now: () => number;
}

const failed = (output: string, label: string, detail?: string): ToolOutcome => ({ output, step: { label, detail, ok: false }, changes: [] });
const said = (output: string, label: string, ok = true, detail?: string): ToolOutcome => ({ output, step: { label, ok, ...(detail ? { detail } : {}) }, changes: [] });

const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : typeof value === "string" && value ? [value] : []);

function nextEvidenceId(evidence: EvidenceRecord[], kind: EvidenceRecord["kind"]): string {
  const prefix = kind === "lean" ? "L" : "C";
  return `${prefix}${evidence.filter((e) => e.kind === kind).length + 1}`;
}

/** Evidence an agent cited, as the runtime's own records have it; a reference to nothing is an error, not evidence. */
function cite(ctx: ResearchToolContext, ref: string): CheckedEvidence | string {
  const id = ref.trim().replace(/^\[|\]$/g, "").toUpperCase();
  if (/^F\d+$/.test(id)) {
    const f = ctx.findings.get(id);
    if (!f) return `There is no finding ${id} to cite.`;
    return { kind: "finding", ref: f.id, ok: f.status === "established" || f.status === "verified", summary: `${f.title} (${STATUS_LABELS[f.status].toLowerCase()})` };
  }
  const record = ctx.evidence.find((e) => e.id === id);
  if (!record) return `There is no recorded check or computation ${id}. Cite only Lean checks (L1…) and computations (C1…) this session ran.`;
  return { kind: record.kind, ref: record.id, ok: record.ok, summary: record.summary };
}

const author = (ctx: ResearchToolContext): Author => ({ id: ctx.agent.id, role: ctx.agent.role, name: ctx.agent.name });

/** Runs a research agent's tool call. Never throws: problems are reported to the agent. */
export async function runResearchTool(ctx: ResearchToolContext, call: ToolCall): Promise<ToolOutcome & { evidence?: EvidenceRecord }> {
  if (!ctx.agent.tools.includes(call.name as ToolName)) {
    return failed(
      `You don't have ${call.name}. Your tools: ${ctx.agent.tools.join(", ")}. If your objective needs something else, ask the Chair with request_help${ctx.agent.tools.includes("request_help") ? "" : " in your report"}.`,
      `Tried ${call.name}, which a ${ROLES[ctx.agent.role].name} doesn't have`,
    );
  }
  let args: Record<string, unknown>;
  try {
    const parsed: unknown = call.arguments.trim() ? JSON.parse(call.arguments) : {};
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("not an object");
    args = parsed as Record<string, unknown>;
  } catch {
    return failed(`The arguments for ${call.name} weren't a JSON object. Call it again with valid arguments.`, `Couldn't read a ${call.name} call`);
  }
  try {
    switch (call.name) {
      case "read_blocks":
        return await readBlocks(ctx, list(args.blocks));
      case "read_findings":
        return readFindings(ctx, args);
      case "record_finding":
        return recordFinding(ctx, args);
      case "assess_finding":
        return assessFinding(ctx, args);
      case "audit_statement":
        return auditStatement(ctx, args);
      case "request_help": {
        const outcome = ctx.findings.addHelp(author(ctx), ctx.agent.role, text(args.need));
        return outcome.ok ? said(outcome.message, "Asked the Chair for help", true, text(args.need)) : failed(outcome.message, "Couldn't ask for help");
      }
      case "compute":
        return runCompute(ctx, args);
      case "check_lean":
        if (ctx.agent.role === "generalist") return await runTool(ctx.env, ctx.handles, call);
        return await checkLean(ctx, args);
      default:
        return await runTool(ctx.env, ctx.handles, call);
    }
  } catch (err) {
    return failed(`${call.name} failed: ${errorMessage(err)}`, `${call.name} failed`, errorMessage(err));
  }
}

async function readBlocks(ctx: ResearchToolContext, names: string[]): Promise<ToolOutcome> {
  if (!names.length) return failed("Give the handles of the blocks to read, e.g. [\"B2\"].", "Asked for no blocks");
  return ctx.env.transact((doc) => {
    const numbered = numberBlocks(doc.blocks);
    const parts: string[] = [];
    const missing: string[] = [];
    for (const name of names.slice(0, 30)) {
      const id = ctx.handles.id(name);
      const n = id ? numbered.find((x) => x.block.id === id) : undefined;
      if (!n) {
        missing.push(name);
        continue;
      }
      remember(ctx.env, doc, n.block.id);
      const b = n.block;
      const standing = b.suggestion ? "a suggestion awaiting the mathematician's decision (leave it alone)" : b.status ? `status: ${b.status}${b.note ? ` (${b.note})` : ""}` : "no status";
      parts.push(`[${ctx.handles.of(b.id)}] ${n.label} — ${standing}\n${b.source.trim() || "(empty)"}`);
    }
    if (missing.length) parts.push(`No block has the handle ${missing.join(", ")}; read_document lists them.`);
    return { doc, result: said(parts.join("\n\n"), `Read ${names.length === 1 ? "a block" : `${names.length} blocks`}`, !missing.length || parts.length > 1) };
  });
}

function readFindings(ctx: ResearchToolContext, args: Record<string, unknown>): ToolOutcome {
  const all = ctx.findings.list;
  if (!all.length) return said("No findings yet.", "Read the findings");
  const ids = list(args.ids);
  const hidden = (kind: FindingKind) => ctx.agent.role === "independent-replicator" && ["proof", "lemma", "formal", "strategy", "failed-approach"].includes(kind);
  if (ids.length) {
    const wanted = new Set<string>();
    const add = (id: string) => {
      const f = ctx.findings.get(id);
      if (!f || wanted.has(f.id)) return;
      wanted.add(f.id);
      f.dependsOn.forEach(add);
    };
    ids.forEach(add);
    const missing = ids.filter((id) => !ctx.findings.get(id));
    const shown = all.filter((f) => wanted.has(f.id)).map((f) => (hidden(f.kind) ? `${findingHeading(f, ctx.names)}\n(withheld so your replication stays independent)` : describeFinding(f, ctx.names)));
    if (missing.length) shown.push(`No finding has the id ${missing.join(", ")}.`);
    return said(shown.join("\n\n"), `Read ${wanted.size === 1 ? [...wanted][0] : `${wanted.size} findings`}`);
  }
  const status = text(args.status);
  const kind = text(args.kind);
  const chosen = all.filter((f) => (!status || f.status === status) && (!kind || f.kind === kind));
  if (!chosen.length) return said(`No findings${status ? ` that are ${status}` : ""}${kind ? ` of kind ${kind}` : ""}.`, "Read the findings");
  if (status || kind) {
    return said(chosen.map((f) => (hidden(f.kind) ? findingHeading(f, ctx.names) : describeFinding(f, ctx.names))).join("\n\n"), `Read ${chosen.length} findings`);
  }
  return said(chosen.map((f) => findingHeading(f, ctx.names)).join("\n"), "Read the list of findings");
}

function recordFinding(ctx: ResearchToolContext, args: Record<string, unknown>): ToolOutcome {
  const blocks = list(args.blocks).flatMap((h) => {
    const id = ctx.handles.id(h);
    return id ? [id] : [];
  });
  const outcome = ctx.findings.record(author(ctx), {
    kind: text(args.kind) as FindingKind,
    title: text(args.title),
    statement: text(args.statement),
    evidence: text(args.evidence),
    dependsOn: list(args.depends_on),
    about: text(args.about) || undefined,
    blocks,
    significant: args.significant === true,
  });
  if (!outcome.ok || !outcome.finding) return failed(outcome.message, "Couldn't record a finding", outcome.message);
  const f = outcome.finding;
  return said(outcome.message, `Recorded ${f.id}: ${f.title}`, true, f.statement);
}

function assessFinding(ctx: ResearchToolContext, args: Record<string, unknown>): ToolOutcome {
  let evidence: CheckedEvidence | undefined;
  const ref = text(args.evidence).trim();
  if (ref) {
    const cited = cite(ctx, ref);
    if (typeof cited === "string") return failed(cited, "Cited evidence that doesn't exist");
    evidence = cited;
  }
  const stance = text(args.stance) as "supports" | "challenges" | "refutes" | "resolves";
  const outcome = ctx.findings.assess(author(ctx), { finding: text(args.finding), stance, argument: text(args.argument), evidence });
  if (!outcome.ok || !outcome.finding) return failed(outcome.message, "Couldn't record an assessment", outcome.message);
  const verb = { supports: "Supported", challenges: "Challenged", refutes: "Refuted", resolves: "Answered an objection to" }[stance];
  return said(outcome.message, `${verb} ${outcome.finding.id}`, true, text(args.argument));
}

function auditStatement(ctx: ResearchToolContext, args: Record<string, unknown>): ToolOutcome {
  const outcome = ctx.findings.audit(author(ctx), text(args.finding), args.faithful === true, text(args.reasons));
  if (!outcome.ok || !outcome.finding) return failed(outcome.message, "Couldn't record the audit", outcome.message);
  return said(outcome.message, `Audited ${outcome.finding.id}'s Lean statement: ${args.faithful === true ? "faithful" : "not faithful"}`, true, text(args.reasons));
}

function runCompute(ctx: ResearchToolContext, args: Record<string, unknown>): ToolOutcome & { evidence?: EvidenceRecord } {
  let request;
  try {
    request = readComputeRequest(args);
  } catch (err) {
    return failed(err instanceof ComputeError ? err.message : errorMessage(err), "Couldn't read a computation");
  }
  try {
    const result = compute(request);
    const record: EvidenceRecord = {
      id: nextEvidenceId(ctx.evidence, "compute"),
      kind: "compute",
      by: ctx.agent.id,
      at: ctx.now(),
      input: JSON.stringify(args),
      ok: result.ok,
      exact: result.exact,
      summary: result.summary,
    };
    ctx.evidence.push(record);
    return { ...said(`${record.id}: ${result.output}`, `Computed: ${result.summary}`, true, result.output), evidence: record };
  } catch (err) {
    const why = err instanceof ComputeError ? err.message : errorMessage(err);
    return failed(`The computation didn't run: ${why}`, "A computation didn't run", why);
  }
}

async function checkLean(ctx: ResearchToolContext, args: Record<string, unknown>): Promise<ToolOutcome & { evidence?: EvidenceRecord }> {
  const code = text(args.code).trim();
  if (!code) return failed("The Lean file is empty.", "Tried to check an empty Lean file");
  const target = text(args.finding).trim();
  const finding = target ? ctx.findings.get(target) : undefined;
  if (target && !finding) return failed(`There is no finding ${target}. Record the statement with record_finding first, or leave out finding.`, "Named a finding that doesn't exist");
  let check: LeanCheck;
  try {
    check = await ctx.env.lean(code);
  } catch (err) {
    const why = errorMessage(err);
    return failed(`Lean didn't check this file: ${why}`, "Lean didn't run", why);
  }
  const stored: StoredLeanCheck = { ...check, code, checkedAt: ctx.now() };
  const clean = check.outcome === "proved" && check.theorems.length > 0 && check.theorems.every((t) => !t.extraAxioms.length);
  const record: EvidenceRecord = {
    id: nextEvidenceId(ctx.evidence, "lean"),
    kind: "lean",
    by: ctx.agent.id,
    at: ctx.now(),
    input: code,
    ok: clean,
    summary: clean
      ? `Lean accepted ${check.theorems.map((t) => t.name).join(", ")}`
      : check.outcome === "proved"
        ? "Lean accepted it, but it declares no theorem or rests on extra axioms"
        : check.outcome === "incomplete"
          ? "It compiles, with sorry"
          : "Lean reported errors",
    ...(finding ? { finding: finding.id } : {}),
  };
  ctx.evidence.push(record);
  let report = `${record.id}: ${describeCheck(check)}`;
  if (finding) report += `\n\n${ctx.findings.attachFormal(author(ctx), finding.id, code, check).message}`;
  const errors = check.messages.filter((m) => m.severity === "error").length;
  const label =
    check.outcome === "proved"
      ? `Lean accepted ${finding ? `the proof of ${finding.id}` : "the proof"}`
      : check.outcome === "incomplete"
        ? "Lean: it compiles, with sorry"
        : `Lean found ${errors || "some"} ${errors === 1 ? "error" : "errors"}`;
  return {
    output: report,
    step: { label, detail: report, ok: check.outcome === "proved", view: { kind: "lean", code, check: { outcome: check.outcome, messages: check.messages, theorems: check.theorems, seconds: check.seconds } } },
    changes: [],
    leanCheck: stored,
    evidence: record,
  };
}
