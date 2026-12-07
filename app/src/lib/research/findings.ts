// The research state agents share instead of each re-reading everything: findings with their
// provenance, evidence, dependencies and standing. The runtime alone decides a finding's
// standing, by fixed rules over the evidence; no agent and no number of agents can assert it.
//
// - Disproved: a counterexample recorded about it is itself established or verified. An
//   argument alone never disproves, however many agents make it.
// - Verified: Lean accepted its formal statement, with no axioms beyond the standard ones, and
//   an auditor other than whoever ran the check confirmed it states what the finding claims.
// - Established (informally): an independent reviewer of a critical role supported it, nothing
//   is open against it, and everything it depends on is established or verified; or a proof
//   recorded about it is established. One strict review suffices, and no number of supporters
//   outweighs an open objection.
// - Challenged: an objection is open, or something it depends on was disproved.

import type { LeanCheck } from "../types";
import type { RoleId } from "./roles";
import { ROLES } from "./roles";
import type { CheckedEvidence, Finding, FindingAssessment, FindingKind, FindingStatus, HelpRequest } from "./types";

export interface Author {
  id: string;
  role: RoleId;
  name: string;
}

export const FINDING_KINDS: readonly FindingKind[] = [
  "result",
  "lemma",
  "proof",
  "conjecture",
  "counterexample",
  "definition",
  "assumption",
  "computation",
  "formal",
  "literature",
  "strategy",
  "failed-approach",
  "question",
];

export const STATUS_LABELS: Record<FindingStatus, string> = {
  conjectured: "Conjectured",
  proposed: "Proposed",
  challenged: "Challenged",
  disproved: "Disproved",
  established: "Established informally",
  verified: "Verified formally",
};

/** Strongest first, for listing. */
export const STATUS_ORDER: readonly FindingStatus[] = ["verified", "established", "proposed", "conjectured", "challenged", "disproved"];

/** Whether `role`'s support can establish `finding`: an independent review of the right kind. */
export function canEstablish(role: RoleId, finding: Pick<Finding, "kind">): boolean {
  const family = ROLES[role].family;
  if (family === "critical") return true;
  if (role === "referee" || role === "adjudicator" || role === "chief-verifier" || role === "chief-skeptic") return true;
  if (role === "citation-auditor") return finding.kind === "literature";
  if (role === "error-analyst") return finding.kind === "computation";
  return false;
}

/** Whether `role` can rule on an objection someone else raised. */
function canRule(role: RoleId): boolean {
  return role === "adjudicator" || role === "proof-auditor" || role === "chief-verifier";
}

/** A statement in a form where trivial differences (spacing, dollar signs, a final full stop) don't count. */
export function normalizeStatement(text: string): string {
  return text
    .toLowerCase()
    .replace(/\\[,;:! ]/g, " ")
    .replace(/\$+/g, "")
    .replace(/\\left|\\right/g, "")
    .replace(/\s+/g, " ")
    .replace(/\s*([=<>+\-*/^_{}()[\],;:|])\s*/g, "$1")
    .replace(/[.;,\s]+$/, "")
    .trim();
}

const settled = (f: Finding | undefined) => !!f && (f.status === "established" || f.status === "verified");

const isObjection = (a: FindingAssessment) => (a.stance === "challenges" || a.stance === "refutes") && !a.resolvedBy;

export interface RecordInput {
  kind: FindingKind;
  title: string;
  statement: string;
  evidence: string;
  dependsOn?: string[];
  blocks?: string[];
  about?: string;
  significant?: boolean;
}

export interface Outcome {
  ok: boolean;
  /** What the agent is told. */
  message: string;
  finding?: Finding;
}

export class Findings {
  constructor(
    readonly list: Finding[],
    readonly help: HelpRequest[] = [],
    private readonly now: () => number = Date.now,
  ) {}

  get(id: unknown): Finding | undefined {
    if (typeof id !== "string") return undefined;
    const key = id.trim().replace(/^\[|\]$/g, "").toUpperCase();
    return this.list.find((f) => f.id === key);
  }

  private nextId(): string {
    let n = this.list.length + 1;
    while (this.list.some((f) => f.id === `F${n}`)) n++;
    return `F${n}`;
  }

  /** Records a finding, or adds the author's evidence to an existing one stating the same thing. */
  record(author: Author, input: RecordInput): Outcome {
    const statement = input.statement.trim();
    const title = input.title.trim().slice(0, 160) || statement.slice(0, 80);
    if (!statement) return { ok: false, message: "The statement is empty. Write the exact claim." };
    if (!FINDING_KINDS.includes(input.kind)) return { ok: false, message: `There is no kind of finding called ${String(input.kind)}.` };
    const dependsOn: string[] = [];
    for (const ref of input.dependsOn ?? []) {
      const found = this.get(ref);
      if (!found) return { ok: false, message: `There is no finding ${ref} to depend on. read_findings lists them.` };
      if (!dependsOn.includes(found.id)) dependsOn.push(found.id);
    }
    const about = input.about ? this.get(input.about) : undefined;
    if (input.about && !about) return { ok: false, message: `There is no finding ${input.about} for it to be about.` };

    const key = normalizeStatement(statement);
    const same = this.list.find((f) => f.kind === input.kind && normalizeStatement(f.statement) === key && f.about === about?.id);
    if (same) {
      if (same.by === author.id) return { ok: true, message: `You already recorded this as ${same.id}.`, finding: same };
      same.corroborations.push({ by: author.id, evidence: input.evidence.trim(), at: this.now() });
      same.updatedAt = this.now();
      return {
        ok: true,
        message: `${same.id} already states this; your evidence was added to it. Recording it again doesn't establish it: an independent review does.`,
        finding: same,
      };
    }

    const now = this.now();
    const initial: FindingStatus = input.kind === "conjecture" ? "conjectured" : "proposed";
    const finding: Finding = {
      id: this.nextId(),
      kind: input.kind,
      title,
      statement,
      status: initial,
      by: author.id,
      role: author.role,
      evidence: input.evidence.trim(),
      dependsOn,
      blocks: [...new Set(input.blocks ?? [])],
      ...(about ? { about: about.id } : {}),
      assessments: [],
      corroborations: [],
      ...(input.significant ? { significant: true } : {}),
      history: [{ status: initial, why: `Recorded by ${author.name}`, at: now }],
      createdAt: now,
      updatedAt: now,
    };
    this.list.push(finding);
    this.recompute();
    return { ok: true, message: `Recorded as ${finding.id} (${STATUS_LABELS[finding.status].toLowerCase()}).`, finding };
  }

  /** An agent's assessment of a finding. Its effect on the finding's standing follows the rules above. */
  assess(author: Author, input: { finding: string; stance: FindingAssessment["stance"]; argument: string; evidence?: CheckedEvidence }): Outcome {
    const finding = this.get(input.finding);
    if (!finding) return { ok: false, message: `There is no finding ${input.finding}. read_findings lists them.` };
    const argument = input.argument.trim();
    if (!argument) return { ok: false, message: "Say why: the assessment needs its argument." };
    if (!["supports", "challenges", "refutes", "resolves"].includes(input.stance)) return { ok: false, message: `The stance must be supports, challenges, refutes or resolves.` };
    const now = this.now();
    const assessment: FindingAssessment = {
      id: `${finding.id}.${finding.assessments.length + 1}`,
      by: author.id,
      role: author.role,
      stance: input.stance,
      argument,
      ...(input.evidence ? { evidence: input.evidence } : {}),
      at: now,
    };
    let note = "";
    if (input.stance === "resolves") {
      const open = finding.assessments.filter(isObjection);
      const mine = open.filter((a) => a.by === author.id);
      const ruling = canRule(author.role) && author.id !== finding.by;
      const answered = ruling ? open : mine;
      for (const a of answered) a.resolvedBy = { by: author.id, at: now };
      if (!open.length) note = " There was no open objection to resolve.";
      else if (!answered.length) {
        note =
          author.id === finding.by
            ? " Your answer is recorded, but an objection stays open until whoever raised it, or an independent auditor or adjudicator, resolves it."
            : " Only whoever raised an objection, or an independent auditor or adjudicator, can resolve it.";
      }
    }
    if (input.stance === "supports" && author.id === finding.by) note = " Supporting your own finding doesn't change its standing; an independent review does.";
    if (input.stance === "supports" && author.id !== finding.by && !canEstablish(author.role, finding)) {
      note = ` Your support is recorded; establishing ${finding.id} takes an independent review by a critical role.`;
    }
    if (input.stance === "refutes") {
      note = ` A refutation stands as an objection. ${finding.id} is disproved once a counterexample recorded about it (record_finding, kind counterexample, about ${finding.id}) is independently confirmed.`;
    }
    finding.assessments.push(assessment);
    finding.updatedAt = now;
    this.recompute();
    return { ok: true, message: `${finding.id} is now ${STATUS_LABELS[finding.status].toLowerCase()}.${note}`, finding };
  }

  /** Lean's verdict on a finding's formal statement, as the check_lean tool returned it. */
  attachFormal(author: Author, id: string, code: string, check: Pick<LeanCheck, "outcome" | "theorems">): Outcome {
    const finding = this.get(id);
    if (!finding) return { ok: false, message: `There is no finding ${id} to attach the check to.` };
    const sameCode = finding.formal?.code === code;
    finding.formal = {
      code,
      outcome: check.outcome,
      theorems: check.theorems.map((t) => t.name),
      extraAxioms: [...new Set(check.theorems.flatMap((t) => t.extraAxioms))],
      checkedAt: this.now(),
      by: author.id,
      // An audit of other code says nothing about this code.
      ...(sameCode && finding.formal?.audit ? { audit: finding.formal.audit } : {}),
    };
    finding.updatedAt = this.now();
    this.recompute();
    if (check.outcome !== "proved") return { ok: true, message: `Lean's verdict is attached to ${finding.id}; it doesn't verify it.`, finding };
    if (finding.formal.extraAxioms.length) {
      return { ok: true, message: `Lean accepted it, but it relies on ${finding.formal.extraAxioms.join(", ")}, so ${finding.id} isn't verified.`, finding };
    }
    if (!check.theorems.length) return { ok: true, message: `Lean accepted the file, but it declares no theorem, so nothing about ${finding.id} is verified.`, finding };
    if (finding.status === "verified") return { ok: true, message: `${finding.id} is verified: Lean accepted it, and its statement was audited.`, finding };
    return {
      ok: true,
      message: `Lean accepted it. ${finding.id} becomes verified once a Statement Auditor (not you) confirms the theorem states exactly what ${finding.id} claims.`,
      finding,
    };
  }

  /** A Statement Auditor's verdict on whether a finding's Lean theorem says what the finding claims. */
  audit(author: Author, id: string, faithful: boolean, reasons: string): Outcome {
    const finding = this.get(id);
    if (!finding) return { ok: false, message: `There is no finding ${id}.` };
    if (!finding.formal) return { ok: false, message: `${finding.id} has no Lean check attached. The Formalizer attaches one with check_lean.` };
    if (finding.formal.by === author.id) return { ok: false, message: "You ran the check yourself; the audit must be independent." };
    if (!reasons.trim()) return { ok: false, message: "Give the clause-by-clause reasons for the verdict." };
    finding.formal.audit = { by: author.id, faithful, reasons: reasons.trim(), at: this.now() };
    finding.updatedAt = this.now();
    this.recompute();
    if (!faithful) return { ok: true, message: `Recorded: the theorem doesn't state what ${finding.id} claims, so Lean's acceptance doesn't verify it.`, finding };
    if (finding.formal.outcome !== "proved") return { ok: true, message: `Recorded. Lean hasn't accepted a proof of it yet, so ${finding.id} isn't verified.`, finding };
    return { ok: true, message: `${finding.id} is now ${STATUS_LABELS[finding.status].toLowerCase()}.`, finding };
  }

  /** The standing the rules give `finding` now. */
  standing(finding: Finding): FindingStatus {
    const about = this.list.filter((g) => g.about === finding.id && g !== finding);
    const deps = finding.dependsOn.map((id) => this.get(id));
    if (about.some((g) => g.kind === "counterexample" && settled(g))) return "disproved";
    const formal = finding.formal;
    if (formal && formal.outcome === "proved" && !formal.extraAxioms.length && formal.theorems.length > 0 && formal.audit?.faithful && formal.audit.by !== formal.by) return "verified";
    if (finding.assessments.some(isObjection) || deps.some((d) => d?.status === "disproved")) return "challenged";
    const reviewed = finding.assessments.some((a) => a.stance === "supports" && a.by !== finding.by && canEstablish(a.role, finding));
    const depsSettled = deps.every(settled);
    const proved = about.some((g) => g.kind === "proof" && settled(g));
    if ((reviewed && depsSettled) || proved) return "established";
    return finding.kind === "conjecture" ? "conjectured" : "proposed";
  }

  /**
   * Brings every finding's standing up to date, dependencies first, and returns those that
   * changed. Standing can flow along dependencies and "about" links, so this repeats until
   * nothing moves.
   */
  recompute(): { finding: Finding; from: FindingStatus }[] {
    const changed = new Map<string, { finding: Finding; from: FindingStatus }>();
    for (let pass = 0; pass < this.list.length + 2; pass++) {
      let moved = false;
      for (const f of this.list) {
        const next = this.standing(f);
        if (next === f.status) continue;
        if (!changed.has(f.id)) changed.set(f.id, { finding: f, from: f.status });
        f.history.push({ status: next, why: this.why(f, next), at: this.now() });
        f.status = next;
        f.updatedAt = this.now();
        moved = true;
      }
      if (!moved) break;
    }
    return [...changed.values()].filter((c) => c.finding.status !== c.from);
  }

  /** Why `f` stands as it does, naming the evidence: shown with it, and kept in its history. */
  private why(f: Finding, status: FindingStatus): string {
    const about = this.list.filter((g) => g.about === f.id && g !== f);
    switch (status) {
      case "disproved": {
        const c = about.find((g) => g.kind === "counterexample" && settled(g));
        return c ? `${c.id}, a counterexample to it, is ${STATUS_LABELS[c.status].toLowerCase()}` : "A counterexample to it was confirmed";
      }
      case "verified":
        return "Lean accepted it, and an independent audit found the Lean statement faithful";
      case "challenged": {
        const bad = f.dependsOn.find((id) => this.get(id)?.status === "disproved");
        if (bad) return `It rests on ${bad}, which was disproved`;
        const open = f.assessments.filter(isObjection);
        return open.length === 1 ? `An objection by the ${ROLES[open[0].role].name} is open` : `${open.length} objections are open`;
      }
      case "established": {
        const proof = about.find((g) => g.kind === "proof" && settled(g));
        if (proof) return `${proof.id}, a proof of it, is ${STATUS_LABELS[proof.status].toLowerCase()}`;
        const reviewers = [...new Set(f.assessments.filter((a) => a.stance === "supports" && a.by !== f.by && canEstablish(a.role, f)).map((a) => ROLES[a.role].name))];
        return `An independent ${reviewers.join(" and ") || "reviewer"} supported it, and nothing is open against it`;
      }
      default:
        return "No independent review stands for it";
    }
  }

  /** Findings where reviewers disagree, or an objection stands against a claimed result: work for an adjudicator. */
  conflicts(): Finding[] {
    return this.list.filter((f) => {
      const objections = f.assessments.filter(isObjection);
      if (!objections.length) return false;
      const reviewedFor = f.assessments.some((a) => a.stance === "supports" && a.by !== f.by && canEstablish(a.role, f));
      return reviewedFor || f.significant || f.kind === "result";
    });
  }

  /** A signature of where the findings stand, to tell progress from stagnation. */
  progress(): string {
    const counts = new Map<FindingStatus, number>();
    for (const f of this.list) counts.set(f.status, (counts.get(f.status) ?? 0) + 1);
    return [this.list.length, ...["verified", "established", "disproved"].map((s) => counts.get(s as FindingStatus) ?? 0)].join("/");
  }

  addHelp(author: Author, role: RoleId, need: string): Outcome {
    const text = need.trim();
    if (!text) return { ok: false, message: "Say what you need." };
    this.help.push({ id: `H${this.help.length + 1}`, by: author.id, role, need: text, at: this.now() });
    return { ok: true, message: "Your request goes to the Chair, who decides at its next reassessment. Carry on with your objective meanwhile." };
  }
}

// ---------------------------------------------------------------------------
// What agents are shown of the findings.

const KINDS_HIDDEN_FROM_REPLICATORS: ReadonlySet<FindingKind> = new Set(["proof", "lemma", "formal", "strategy", "failed-approach"]);

/** Whether an agent replicating independently may see `finding` in full. */
export function visibleTo(role: RoleId, finding: Finding): boolean {
  return role !== "independent-replicator" || !KINDS_HIDDEN_FROM_REPLICATORS.has(finding.kind);
}

/** One finding's heading line. */
export function findingHeading(f: Finding, names: (agentId: string) => string): string {
  const deps = f.dependsOn.length ? `; depends on ${f.dependsOn.join(", ")}` : "";
  const about = f.about ? `; about ${f.about}` : "";
  const req = f.requirement ? `; requires: ${f.requirement}` : "";
  return `${f.id} [${STATUS_LABELS[f.status]}] ${f.kind}: ${f.title} (by ${names(f.by)}${about}${deps}${req})`;
}

/**
 * The findings an agent is shown, most relevant first: those it was pointed to and what they
 * rest on, those about its blocks, then the settled ones, then the rest. Statements are given
 * whole or not at all; past `maxChars`, the rest are listed by heading only, to be read with
 * read_findings. Nothing in a statement is ever shortened or reworded.
 */
export function digest(
  findings: Finding[],
  o: { role: RoleId; focus?: string[]; blocks?: string[]; maxChars: number; names: (agentId: string) => string },
): string {
  if (!findings.length) return "No findings yet.";
  const byId = new Map(findings.map((f) => [f.id, f]));
  const focus = new Set<string>();
  const add = (id: string) => {
    if (focus.has(id) || !byId.has(id)) return;
    focus.add(id);
    const f = byId.get(id)!;
    for (const dep of f.dependsOn) add(dep);
    if (f.about) add(f.about);
  };
  for (const id of o.focus ?? []) add(id);
  const blocks = new Set(o.blocks ?? []);
  const rank = (f: Finding) => (focus.has(f.id) ? 0 : f.blocks.some((b) => blocks.has(b)) ? 1 : settled(f) ? 2 : f.status === "challenged" || f.status === "disproved" ? 3 : 4);
  const ordered = [...findings].sort((a, b) => rank(a) - rank(b) || b.updatedAt - a.updatedAt);
  const lines: string[] = [];
  const briefly: string[] = [];
  let used = 0;
  for (const f of ordered) {
    const heading = findingHeading(f, o.names);
    if (!visibleTo(o.role, f)) {
      briefly.push(`${f.id} [${STATUS_LABELS[f.status]}] ${f.kind} (withheld so your work stays independent)`);
      continue;
    }
    const full = `${heading}\n${f.statement}`;
    if (used + full.length <= o.maxChars) {
      lines.push(full);
      used += full.length + 2;
    } else {
      briefly.push(heading);
    }
  }
  if (briefly.length) lines.push(`Not shown in full here (read_findings gives them):\n${briefly.join("\n")}`);
  return lines.join("\n\n");
}

/** A finding in full, for read_findings. */
export function describeFinding(f: Finding, names: (agentId: string) => string): string {
  const parts = [findingHeading(f, names), `Statement: ${f.statement}`];
  if (f.evidence) parts.push(`Offered by its author: ${f.evidence}`);
  for (const c of f.corroborations) parts.push(`Also recorded by ${names(c.by)}: ${c.evidence}`);
  for (const a of f.assessments) {
    const evidence = a.evidence ? ` [evidence: ${a.evidence.kind} ${a.evidence.ref}, ${a.evidence.ok ? "checked" : "not confirmed"}: ${a.evidence.summary}]` : "";
    const resolved = a.resolvedBy ? ` (resolved by ${names(a.resolvedBy.by)})` : "";
    parts.push(`${names(a.by)} ${a.stance}${resolved}: ${a.argument}${evidence}`);
  }
  if (f.formal) {
    const audit = f.formal.audit ? `; statement audit by ${names(f.formal.audit.by)}: ${f.formal.audit.faithful ? "faithful" : "not faithful"} (${f.formal.audit.reasons})` : "; statement not yet audited";
    parts.push(`Lean (${names(f.formal.by)}): ${f.formal.outcome}${f.formal.theorems.length ? `, theorems ${f.formal.theorems.join(", ")}` : ""}${f.formal.extraAxioms.length ? `, extra axioms ${f.formal.extraAxioms.join(", ")}` : ""}${audit}\n${f.formal.code}`);
  }
  return parts.join("\n");
}
