// The shared research state: findings, and the rules by which the runtime, never a vote, sets
// where each one stands. Then the tools agents use on it, with their permissions.

import { describe, expect, it } from "vitest";
import { Handles, type AgentEnv } from "../agent";
import type { Doc, LeanCheck } from "../types";
import { NO_USAGE } from "../usage";
import { digest, Findings, normalizeStatement, visibleTo, type Author } from "./findings";
import { toolNamesFor, runResearchTool, type ResearchToolContext } from "./tools";
import { ROLES, type RoleId } from "./roles";
import type { AgentInstance, EvidenceRecord } from "./types";

const who = (id: string, role: RoleId): Author => ({ id, role, name: ROLES[role].name });
const prover = who("p", "prover");
const prover2 = who("p2", "prover");
const skeptic = who("s", "skeptic");
const editor = who("e", "editor");
const hunter = who("h", "counterexample-hunter");
const formalizer = who("f", "formalizer");
const auditor = who("a", "statement-auditor");
const adjudicator = who("j", "adjudicator");

const state = () => new Findings([], [], () => 1000);
const claim = (f: Findings, author: Author, statement: string, extra: Partial<Parameters<Findings["record"]>[1]> = {}) =>
  f.record(author, { kind: "result", title: statement.slice(0, 30), statement, evidence: "an argument", ...extra }).finding!;

describe("findings", () => {
  it("records a claim exactly, and counts the same statement from someone else as corroboration, not as more of it", () => {
    const f = state();
    const a = claim(f, prover, "For all $n \\ge 1$, $\\sum_{k=1}^n (2k-1) = n^2$.");
    expect(a).toMatchObject({ id: "F1", status: "proposed", statement: "For all $n \\ge 1$, $\\sum_{k=1}^n (2k-1) = n^2$." });
    const again = f.record(prover2, { kind: "result", title: "same", statement: "for all n \\ge 1, \\sum_{k=1}^n (2k-1)=n^2", evidence: "by telescoping" });
    expect(again.finding!.id).toBe("F1");
    expect(f.list).toHaveLength(1);
    expect(a.corroborations).toEqual([{ by: "p2", evidence: "by telescoping", at: 1000 }]);
    // Agreement isn't review.
    expect(a.status).toBe("proposed");
    expect(normalizeStatement("$a + b = c$.")).toBe(normalizeStatement("a+b=c"));
    expect(f.record(prover, { kind: "result", title: "", statement: " ", evidence: "" }).ok).toBe(false);
    expect(f.record(prover, { kind: "result", title: "x", statement: "y", evidence: "", dependsOn: ["F9"] }).ok).toBe(false);
  });

  it("establishes a claim only by an independent critical review, never by its author or a non-critic", () => {
    const f = state();
    const a = claim(f, prover, "Claim A");
    f.assess(prover, { finding: "F1", stance: "supports", argument: "I'm sure." });
    expect(a.status).toBe("proposed");
    f.assess(editor, { finding: "F1", stance: "supports", argument: "Reads well." });
    expect(a.status).toBe("proposed");
    f.assess(skeptic, { finding: "F1", stance: "supports", argument: "Checked each step; the induction is complete." });
    expect(a.status).toBe("established");
    expect(a.history[a.history.length - 1]).toMatchObject({ status: "established", why: "An independent Skeptic supported it, and nothing is open against it" });
  });

  it("keeps a claim challenged while an objection is open, whatever the count of support", () => {
    const f = state();
    const a = claim(f, prover, "Claim B");
    f.assess(skeptic, { finding: "F1", stance: "supports", argument: "Fine." });
    f.assess(who("s2", "proof-auditor"), { finding: "F1", stance: "supports", argument: "Fine." });
    f.assess(hunter, { finding: "F1", stance: "challenges", argument: "Step 3 divides by n-1, which is 0 for n=1." });
    expect(a.status).toBe("challenged");
    // The author's answer doesn't close the objection.
    const answered = f.assess(prover, { finding: "F1", stance: "resolves", argument: "n=1 is the base case." });
    expect(answered.message).toContain("stays open");
    expect(a.status).toBe("challenged");
    // Whoever raised it can, and so can an adjudicator.
    f.assess(hunter, { finding: "F1", stance: "resolves", argument: "Agreed: the base case covers it." });
    expect(a.status).toBe("established");
    f.assess(hunter, { finding: "F1", stance: "challenges", argument: "And step 5?" });
    expect(a.status).toBe("challenged");
    f.assess(adjudicator, { finding: "F1", stance: "resolves", argument: "Step 5 follows from step 4 directly." });
    expect(a.status).toBe("established");
  });

  it("disproves a claim only by a counterexample that is itself confirmed", () => {
    const f = state();
    const a = claim(f, prover, "Every even N ≥ 4 is a sum of consecutive odd numbers.", { kind: "conjecture" });
    expect(a.status).toBe("conjectured");
    const refuted = f.assess(hunter, { finding: "F1", stance: "refutes", argument: "N = 6 isn't." });
    expect(refuted.message).toContain("disproved once a counterexample");
    expect(a.status).toBe("challenged");
    const c = claim(f, hunter, "6 is not a sum of two or more consecutive odd positive integers.", { kind: "counterexample", about: "F1" });
    expect(a.status).toBe("challenged");
    f.assess(skeptic, { finding: c.id, stance: "supports", argument: "1+3=4, 3+5=8, and 1+3+5=9: nothing sums to 6." });
    expect(c.status).toBe("established");
    expect(a.status).toBe("disproved");
    expect(a.history[a.history.length - 1]!.why).toBe("F2, a counterexample to it, is established informally");
  });

  it("verifies a claim only when Lean accepted a theorem without extra axioms and someone else audited its statement", () => {
    const f = state();
    const a = claim(f, prover, "Claim C");
    const proved = (axioms: string[] = []): Pick<LeanCheck, "outcome" | "theorems"> => ({ outcome: "proved", theorems: [{ name: "c", extraAxioms: axioms }] as LeanCheck["theorems"] });
    f.attachFormal(formalizer, "F1", "theorem c : True := trivial", proved());
    expect(a.status).toBe("proposed");
    // The one who ran the check can't audit it.
    expect(f.audit(formalizer, "F1", true, "Says the same.").ok).toBe(false);
    f.audit(auditor, "F1", false, "It proves True, not the claim.");
    expect(a.status).toBe("proposed");
    f.audit(auditor, "F1", true, "Clause by clause, the same.");
    expect(a.status).toBe("verified");
    // New code drops the audit; extra axioms never verify.
    f.attachFormal(formalizer, "F1", "theorem c : True := by sorry_free", proved(["Classical.choice_extra"]));
    expect(a.status).toBe("proposed");
    expect(a.formal?.audit).toBeUndefined();
  });

  it("challenges what rests on a disproved finding", () => {
    const f = state();
    claim(f, prover, "Lemma L", { kind: "lemma" });
    const t = claim(f, prover, "Theorem T", { dependsOn: ["F1"] });
    f.assess(skeptic, { finding: "F2", stance: "supports", argument: "Follows from L." });
    expect(t.status).toBe("proposed");
    f.assess(skeptic, { finding: "F1", stance: "supports", argument: "Fine." });
    expect(t.status).toBe("established");
    const c = claim(f, hunter, "L fails at 7", { kind: "counterexample", about: "F1" });
    f.assess(skeptic, { finding: c.id, stance: "supports", argument: "Checked: 7 fails." });
    expect(f.get("F1")!.status).toBe("disproved");
    expect(t.status).toBe("challenged");
    expect(t.history[t.history.length - 1]!.why).toBe("It rests on F1, which was disproved");
  });

  it("flags conflicts for an adjudicator, and tells progress from stagnation", () => {
    const f = state();
    claim(f, prover, "Main", { significant: true });
    const before = f.progress();
    expect(f.conflicts()).toEqual([]);
    f.assess(hunter, { finding: "F1", stance: "challenges", argument: "Gap." });
    expect(f.conflicts().map((x) => x.id)).toEqual(["F1"]);
    f.assess(hunter, { finding: "F1", stance: "resolves", argument: "Filled." });
    f.assess(skeptic, { finding: "F1", stance: "supports", argument: "Fine." });
    expect(f.progress()).not.toBe(before);
  });

  it("withholds proofs from an independent replicator, and never shortens a statement in a digest", () => {
    const f = state();
    const long = `Lemma: ${"x".repeat(500)}`;
    claim(f, prover, "Short result");
    const proof = claim(f, prover, "The proof goes by induction.", { kind: "proof", about: "F1" });
    claim(f, prover, long, { kind: "lemma" });
    expect(visibleTo("independent-replicator", proof)).toBe(false);
    expect(visibleTo("skeptic", proof)).toBe(true);
    const shown = digest(f.list, { role: "independent-replicator", maxChars: 200, names: () => "Prover" });
    expect(shown).toContain("withheld so your work stays independent");
    expect(shown).not.toContain("by induction");
    expect(shown).not.toContain("x".repeat(100));
    expect(shown).toContain("Not shown in full here");
    const all = digest(f.list, { role: "skeptic", maxChars: 10_000, names: () => "Prover" });
    expect(all).toContain(long);
  });
});

// ---------------------------------------------------------------------------

const doc: Doc = {
  id: "d1",
  projectId: "p1",
  title: "T",
  lede: "",
  blocks: [{ id: "a", source: "**Theorem 1.** *A claim.*" }],
  threads: [],
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  status: "open",
  pending: 0,
};

function context(role: RoleId, lean?: (code: string) => Promise<LeanCheck>, shared?: { findings: Findings; evidence: EvidenceRecord[] }) {
  const agent: AgentInstance = {
    id: `${role}-1`,
    role,
    name: ROLES[role].name,
    objective: "",
    blocks: [],
    dependsOn: [],
    model: { provider: "chatgpt", model: "m" },
    routing: "",
    tools: toolNamesFor(role, { lean: true, literature: true }),
    state: "working",
    allocation: { rounds: 4, priority: 0 },
    rounds: 0,
    steps: [],
    changed: 0,
    recruitedBy: "chair",
    recruitedAt: 0,
    runs: 1,
    failures: 0,
    usage: { ...NO_USAGE },
  };
  let current = doc;
  const env: AgentEnv = {
    async transact(fn) {
      const out = fn(current);
      current = out.doc;
      return out.result;
    },
    read: async () => current,
    documents: [],
    lean: lean ?? (async () => ({ outcome: "proved", messages: [], theorems: [{ name: "t", extraAxioms: [] }], seconds: 1 }) as unknown as LeanCheck),
    origin: { threadId: "t1", messageId: "m1" },
    seen: new Map(),
  };
  const ctx: ResearchToolContext = {
    agent,
    env,
    handles: new Handles(doc.blocks),
    findings: shared?.findings ?? new Findings([], [], () => 5),
    evidence: shared?.evidence ?? [],
    names: (id) => id,
    now: () => 5,
  };
  return ctx;
}

const call = (name: string, args: Record<string, unknown>) => ({ id: "c", name, arguments: JSON.stringify(args) });

describe("research tools", () => {
  it("refuses a tool the role doesn't have, and says so", async () => {
    const ctx = context("skeptic");
    const out = await runResearchTool(ctx, call("edit_block", { block: "B1", text: "x" }));
    expect(out.step).toMatchObject({ ok: false, label: "Tried edit_block, which a Skeptic doesn't have" });
    expect(out.changes).toEqual([]);
  });

  it("keeps each computation as evidence that can be cited, and refuses citations of nothing", async () => {
    const shared = { findings: new Findings([], [], () => 5), evidence: [] as EvidenceRecord[] };
    const hunterCtx = context("counterexample-hunter", undefined, shared);
    const proverCtx = context("prover", undefined, shared);
    await runResearchTool(proverCtx, call("record_finding", { kind: "conjecture", title: "Squares", statement: "$2^n > n^2$ for all $n \\ge 5$", evidence: "small cases" }));
    const computed = await runResearchTool(hunterCtx, call("compute", { op: "check", claim: "2^n > n^2", ranges: { n: [5, 2000] } }));
    expect(computed.evidence).toMatchObject({ id: "C1", kind: "compute", ok: true, exact: true });
    expect(computed.output).toMatch(/^C1: /);
    const fake = await runResearchTool(hunterCtx, call("assess_finding", { finding: "F1", stance: "supports", argument: "Holds.", evidence: "C7" }));
    expect(fake.step).toMatchObject({ ok: false, label: "Cited evidence that doesn't exist" });
    const cited = await runResearchTool(hunterCtx, call("assess_finding", { finding: "F1", stance: "supports", argument: "Holds for every n up to 2000.", evidence: "C1" }));
    expect(cited.step.ok).toBe(true);
    const f = shared.findings.get("F1")!;
    expect(f.assessments[0].evidence).toMatchObject({ kind: "compute", ref: "C1", ok: true });
    // A computation over cases is evidence, not proof: the hunter's support establishes it as a critic would, no more.
    expect(f.status).toBe("established");
  });

  it("attaches Lean's verdict to a finding and records the check; only an audit by someone else verifies it", async () => {
    const shared = { findings: new Findings([], [], () => 5), evidence: [] as EvidenceRecord[] };
    const f = context("formalizer", undefined, shared);
    await runResearchTool(f, call("record_finding", { kind: "result", title: "T", statement: "A claim.", evidence: "proof" }));
    const checked = await runResearchTool(f, call("check_lean", { code: "theorem t : True := trivial", finding: "F1" }));
    expect(checked.evidence).toMatchObject({ id: "L1", kind: "lean", ok: true, finding: "F1" });
    expect(checked.output).toContain("becomes verified once a Statement Auditor");
    expect(shared.findings.get("F1")!.status).toBe("proposed");
    const a = context("statement-auditor", undefined, shared);
    await runResearchTool(a, call("audit_statement", { finding: "F1", faithful: true, reasons: "Same statement." }));
    expect(shared.findings.get("F1")!.status).toBe("verified");
  });

  it("reports a Lean check that didn't run, without recording evidence", async () => {
    const ctx = context("formalizer", async () => {
      throw new Error("Lean isn't set up.");
    });
    const out = await runResearchTool(ctx, call("check_lean", { code: "theorem t : True := trivial" }));
    expect(out.step).toMatchObject({ ok: false, label: "Lean didn't run" });
    expect(ctx.evidence).toEqual([]);
  });

  it("reads blocks by handle and marks them seen, so later edits are guarded against stale reads", async () => {
    const ctx = context("prover");
    const out = await runResearchTool(ctx, call("read_blocks", { blocks: ["B1", "B9"] }));
    expect(out.output).toContain("[B1] Theorem 1");
    expect(out.output).toContain("No block has the handle B9");
    expect(ctx.env.seen?.get("a")).toBe("**Theorem 1.** *A claim.*");
  });
});
