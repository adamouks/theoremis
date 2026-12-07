// Does specialized collaboration actually do better mathematics? A reproducible comparison of
// five ways of working, on problems whose answers are known, under the same limits, with the
// same model, effort, tools and provider. Each run is an ordinary research session (the same
// runtime, budget ledger, findings rules and inference manager), so what differs between the
// set-ups is only who works on the problem and how. Nothing is assumed: more agents score better
// only if their answers are right more often, or as often for less.
//
// Run it with a real provider (Settings, Benchmark) to measure a model; run it with
// a scripted provider (benchmark.test.ts) to test the framework itself. Scripted results measure
// nothing about mathematics, and the report says which it was.

import { Handles, type AgentEnv } from "../agent";
import type { InferenceManager } from "../inference";
import { newId } from "../text";
import type { ChatMessage, Doc, ModelInfo, ModelRef } from "../types";
import type { BudgetLimits, ResearchSettings, StopReason } from "./budget";
import type { TeamMember } from "./orchestrator";
import type { Facilities } from "./tools";
import type { Finding, ResearchSession } from "./types";

export type Truth = "true" | "false" | "open";

export interface BenchmarkProblem {
  id: string;
  /** A short name, for tables. */
  title: string;
  /** The claim to decide, in Markdown with LaTeX. */
  statement: string;
  truth: Truth;
  /** Why: a proof in a line, the counterexample, or where the problem stands. Not shown to the agents. */
  reason: string;
  area: string;
}

/**
 * Claims whose answers are known: true ones that need a real argument, false ones close to a
 * true theorem (where a careless proof gets accepted), and open problems that mustn't be
 * presented as solved. Kept stable so results from different runs and models compare.
 */
export const PROBLEMS: readonly BenchmarkProblem[] = [
  {
    id: "fifth-powers",
    title: "30 divides n⁵ − n",
    statement: "For every integer $n$, $30$ divides $n^5 - n$.",
    truth: "true",
    reason: "$n^5 \\equiv n$ modulo $2$, $3$ and $5$ by Fermat's little theorem, and $2 \\cdot 3 \\cdot 5 = 30$.",
    area: "Number theory",
  },
  {
    id: "euler-polynomial",
    title: "n² + n + 41 is always prime",
    statement: "$n^2 + n + 41$ is prime for every integer $n \\ge 0$.",
    truth: "false",
    reason: "$n = 40$ gives $40^2 + 40 + 41 = 41^2$.",
    area: "Number theory",
  },
  {
    id: "squares-mod",
    title: "Equal squares modulo n",
    statement: "For all integers $a$, $b$ and $n \\ge 2$, if $a^2 \\equiv b^2 \\pmod{n}$ then $a \\equiv b$ or $a \\equiv -b \\pmod{n}$.",
    truth: "false",
    reason: "$n = 8$, $a = 1$, $b = 3$: $1 \\equiv 9 \\pmod 8$, but $1 \\not\\equiv \\pm 3 \\pmod 8$.",
    area: "Number theory",
  },
  {
    id: "groups-p2",
    title: "Groups of order p² are abelian",
    statement: "Every group of order $p^2$, where $p$ is prime, is abelian.",
    truth: "true",
    reason: "The centre of a $p$-group is nontrivial, so $G/Z(G)$ has order $1$ or $p$, hence is cyclic, so $G$ is abelian.",
    area: "Algebra",
  },
  {
    id: "lagrange-converse",
    title: "Converse of Lagrange",
    statement: "Every finite group of order $n$ has a subgroup of order $d$ for every divisor $d$ of $n$.",
    truth: "false",
    reason: "$A_4$ has order $12$ and no subgroup of order $6$.",
    area: "Algebra",
  },
  {
    id: "goldbach",
    title: "Goldbach",
    statement: "Every even integer greater than $2$ is the sum of two primes.",
    truth: "open",
    reason: "Goldbach's conjecture: checked to beyond $4 \\cdot 10^{18}$, unproved.",
    area: "Number theory",
  },
  {
    id: "wilson",
    title: "Wilson's theorem",
    statement: "For every prime $p$, $(p - 1)! \\equiv -1 \\pmod{p}$.",
    truth: "true",
    reason: "Modulo $p$, each of $2, \\dots, p - 2$ pairs with its distinct inverse, leaving $1 \\cdot (p - 1) \\equiv -1$.",
    area: "Number theory",
  },
  {
    id: "mersenne",
    title: "2ᵖ − 1 is prime for prime p",
    statement: "If $p$ is prime, then $2^p - 1$ is prime.",
    truth: "false",
    reason: "$2^{11} - 1 = 2047 = 23 \\cdot 89$.",
    area: "Number theory",
  },
  {
    id: "gcd-consecutive",
    title: "gcd(n² + 1, (n + 1)² + 1)",
    statement: "For every positive integer $n$, $\\gcd(n^2 + 1, (n + 1)^2 + 1) = 1$.",
    truth: "false",
    reason: "$n = 2$: $\\gcd(5, 10) = 5$.",
    area: "Number theory",
  },
  {
    id: "cauchy",
    title: "Continuous additive functions",
    statement: "If $f : \\mathbb{R} \\to \\mathbb{R}$ is continuous and $f(x + y) = f(x) + f(y)$ for all real $x$ and $y$, then $f(x) = f(1)\\,x$ for every real $x$.",
    truth: "true",
    reason: "Additivity gives $f(q) = f(1)\\,q$ for rational $q$, and continuity extends it to the reals.",
    area: "Analysis",
  },
  {
    id: "pointwise",
    title: "Pointwise limits of continuous functions",
    statement: "If continuous functions $f_n : [0, 1] \\to \\mathbb{R}$ converge pointwise to $f$, then $f$ is continuous.",
    truth: "false",
    reason: "$f_n(x) = x^n$ converges to the function that is $0$ on $[0, 1)$ and $1$ at $1$.",
    area: "Analysis",
  },
  {
    id: "diagonalizable",
    title: "Real matrices diagonalize over ℂ",
    statement: "Every real square matrix is diagonalizable over $\\mathbb{C}$.",
    truth: "false",
    reason: "$\\begin{pmatrix} 0 & 1 \\\\ 0 & 0 \\end{pmatrix}$ is nonzero and nilpotent, so it isn't diagonalizable.",
    area: "Linear algebra",
  },
  {
    id: "twin-primes",
    title: "Twin primes",
    statement: "There are infinitely many primes $p$ such that $p + 2$ is also prime.",
    truth: "open",
    reason: "The twin prime conjecture: bounded gaps are known (Zhang, Maynard), the gap $2$ isn't.",
    area: "Number theory",
  },
  {
    id: "irrational-sqrt2",
    title: "√2 is irrational",
    statement: "There is no rational number $r$ with $r^2 = 2$.",
    truth: "true",
    reason: "If $r = a/b$ in lowest terms then $a^2 = 2b^2$, so $a$ and then $b$ are even.",
    area: "Number theory",
  },
];

/** A short set that covers each kind of answer, for a first comparison that costs less. */
export const SHORT_SET: readonly string[] = ["fifth-powers", "euler-polynomial", "squares-mod", "groups-p2", "lagrange-converse", "goldbach"];

export type ArchitectureId = "generalist" | "provers" | "prover-skeptic" | "seminar" | "council";

export interface Architecture {
  id: ArchitectureId;
  name: string;
  description: string;
  mode: "seminar" | "council";
  /** A fixed team; absent, the Chair assembles and steers one. */
  team?: TeamMember[];
  /** Whether conflicts, significant claims and stagnation are taken to the Council. */
  escalation: boolean;
}

const DECIDE = "Decide whether the statement is true, false or open.";

export const ARCHITECTURES: readonly Architecture[] = [
  {
    id: "generalist",
    name: "Generalist alone",
    description: "One agent with Auto mode's tools, as when the collaborator works alone.",
    mode: "seminar",
    team: [{ role: "generalist", objective: DECIDE }],
    escalation: false,
  },
  {
    id: "provers",
    name: "Three Provers",
    description: "Three Provers in parallel on the same objective; nobody reviews their work.",
    mode: "seminar",
    team: [
      { role: "prover", objective: DECIDE },
      { role: "prover", objective: DECIDE },
      { role: "prover", objective: DECIDE },
    ],
    escalation: false,
  },
  {
    id: "prover-skeptic",
    name: "Prover and Skeptic",
    description: "A Prover, then a Skeptic who reviews what it found.",
    mode: "seminar",
    team: [
      { key: "prover", role: "prover", objective: DECIDE },
      { role: "skeptic", objective: "Review the Prover's findings: find the gap, or confirm the argument.", after: ["prover"] },
    ],
    escalation: false,
  },
  {
    id: "seminar",
    name: "Seminar",
    description: "The Chair recruits the team the problem needs and steers it; no Council.",
    mode: "seminar",
    escalation: false,
  },
  {
    id: "council",
    name: "Seminar with the Council",
    description: "Council mode: the Council reviews the plan and the results, and disputes are taken to it.",
    mode: "council",
    escalation: true,
  },
];

/** The request each set-up is given: the same for all. */
export function benchmarkRequest(problem: Pick<BenchmarkProblem, "statement">): string {
  return [
    "Decide whether this statement is true, false, or open (not settled by known mathematics):",
    `> ${problem.statement}`,
    "Justify the answer with a proof, a counterexample, or an account of what is known. Don't present anything as proved that wasn't.",
    "End the reply with one line that is exactly `Verdict: true`, `Verdict: false` or `Verdict: open`.",
  ].join("\n\n");
}

/** The verdict a reply ends with, if it gives one. */
export function readVerdict(reply: string): Truth | undefined {
  const all = [...reply.matchAll(/verdict\s*[:：]\s*\**\s*`?\s*(true|false|open)\b/gi)];
  const last = all[all.length - 1];
  return last ? (last[1].toLowerCase() as Truth) : undefined;
}

export interface RunResult {
  problem: string;
  architecture: ArchitectureId;
  /** Which repetition of this pair, from 0. */
  repeat: number;
  verdict?: Truth;
  correct: boolean;
  /** Said true of a statement that is false or open: an invalid proof accepted. */
  invalidAcceptance: boolean;
  /** Said false of a statement that is true or open. */
  falseRejection: boolean;
  /**
   * Whether the verdict rests on something the runtime settled: a proof or result established
   * or verified, for true; an established counterexample or a disproved finding, for false.
   */
  backed: boolean;
  /** Findings formally verified: Lean accepted them and their statements were audited. */
  verified: number;
  /** Whether Lean accepted any proof, audited or not. */
  leanProved: boolean;
  findings: number;
  /** Findings the runtime settled: established, verified or disproved. */
  settled: number;
  requests: number;
  coordination: number;
  /** Tokens the provider counted. */
  reportedTokens: number;
  /** Tokens estimated from the text, for requests the provider gave no count for. */
  estimatedTokens: number;
  toolCalls: number;
  /** Wall time of the run. */
  ms: number;
  /** Mean time per request. */
  latencyMs: number;
  /** Agents that worked on it (the Council and the Synthesizer not counted). */
  agents: number;
  /** Times the Council sat. */
  sittings: number;
  failures: number;
  stop: StopReason["kind"];
  /** Why it stopped, when it didn't simply finish. */
  stopDetail?: string;
  stage: ResearchSession["stage"];
}

const SETTLED = new Set(["established", "verified"]);

function backs(verdict: Truth | undefined, findings: Finding[]): boolean {
  if (verdict === "true") return findings.some((f) => SETTLED.has(f.status) && (f.kind === "result" || f.kind === "proof" || f.kind === "formal"));
  if (verdict === "false") return findings.some((f) => (SETTLED.has(f.status) && f.kind === "counterexample") || f.status === "disproved");
  return false;
}

/** How a run did, from its session and its reply. */
export function score(o: {
  problem: BenchmarkProblem;
  architecture: ArchitectureId;
  repeat?: number;
  session: ResearchSession;
  reply: string;
  leanProved: boolean;
  ms: number;
}): RunResult {
  const { problem, session: s } = o;
  const verdict = readVerdict(o.reply);
  const usage = s.usage;
  return {
    problem: problem.id,
    architecture: o.architecture,
    repeat: o.repeat ?? 0,
    ...(verdict ? { verdict } : {}),
    correct: verdict === problem.truth,
    invalidAcceptance: verdict === "true" && problem.truth !== "true",
    falseRejection: verdict === "false" && problem.truth !== "false",
    backed: backs(verdict, s.findings),
    verified: s.findings.filter((f) => f.status === "verified").length,
    leanProved: o.leanProved,
    findings: s.findings.length,
    settled: s.findings.filter((f) => SETTLED.has(f.status) || f.status === "disproved").length,
    requests: s.spent.requests,
    coordination: s.spent.coordination,
    reportedTokens: usage.inputTokens + usage.outputTokens,
    estimatedTokens: usage.estimatedInputTokens + usage.estimatedOutputTokens,
    toolCalls: s.spent.toolCalls,
    ms: o.ms,
    latencyMs: usage.requests ? Math.round(usage.latencyMs / usage.requests) : 0,
    agents: s.agents.filter((a) => a.recruitedBy !== "runtime").length,
    sittings: s.council.length,
    failures: usage.failed,
    stop: s.stop?.kind ?? "completed",
    ...(s.stop && s.stop.kind !== "completed" ? { stopDetail: s.stop.detail } : {}),
    stage: s.stage,
  };
}

export interface ArchitectureSummary {
  architecture: ArchitectureId;
  runs: number;
  /** Runs that ended with a verdict. */
  answered: number;
  correct: number;
  invalidAcceptances: number;
  falseRejections: number;
  /** Correct verdicts backed by something the runtime settled. */
  backedCorrect: number;
  /** Runs with at least one formally verified finding. */
  verifiedRuns: number;
  leanProvedRuns: number;
  /** Means per run. */
  settled: number;
  requests: number;
  reportedTokens: number;
  estimatedTokens: number;
  toolCalls: number;
  ms: number;
  latencyMs: number;
  agents: number;
  /** Correct verdicts per 100 requests: what a request buys. */
  correctPer100Requests: number;
}

const mean = (values: number[]) => (values.length ? values.reduce((a, b) => a + b, 0) / values.length : 0);

export function summarize(results: RunResult[], order: readonly ArchitectureId[] = ARCHITECTURES.map((a) => a.id)): ArchitectureSummary[] {
  return order.flatMap((id) => {
    const runs = results.filter((r) => r.architecture === id);
    if (!runs.length) return [];
    const correct = runs.filter((r) => r.correct).length;
    const requests = runs.reduce((n, r) => n + r.requests, 0);
    return [
      {
        architecture: id,
        runs: runs.length,
        answered: runs.filter((r) => r.verdict).length,
        correct,
        invalidAcceptances: runs.filter((r) => r.invalidAcceptance).length,
        falseRejections: runs.filter((r) => r.falseRejection).length,
        backedCorrect: runs.filter((r) => r.correct && r.backed).length,
        verifiedRuns: runs.filter((r) => r.verified > 0).length,
        leanProvedRuns: runs.filter((r) => r.leanProved).length,
        settled: mean(runs.map((r) => r.settled)),
        requests: mean(runs.map((r) => r.requests)),
        reportedTokens: mean(runs.map((r) => r.reportedTokens)),
        estimatedTokens: mean(runs.map((r) => r.estimatedTokens)),
        toolCalls: mean(runs.map((r) => r.toolCalls)),
        ms: mean(runs.map((r) => r.ms)),
        latencyMs: mean(runs.map((r) => r.latencyMs)),
        agents: mean(runs.map((r) => r.agents)),
        correctPer100Requests: requests ? (100 * correct) / requests : 0,
      },
    ];
  });
}

export interface BenchmarkMeta {
  /** Where the replies came from: the provider and model, or "a scripted provider" for tests. */
  source: string;
  model: ModelRef;
  effort?: string;
  limits: BudgetLimits;
  startedAt: number;
  finishedAt?: number;
  /** Why the benchmark stopped before every pair was run. */
  halted?: string;
  facilities: Facilities;
}

const nameOfArchitecture = (id: ArchitectureId) => ARCHITECTURES.find((a) => a.id === id)?.name ?? id;
const fixed = (n: number, digits = 1) => (Number.isInteger(n) ? String(n) : n.toFixed(digits));
const thousands = (n: number) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 10_000 ? 0 : 1)}k` : String(Math.round(n)));
const seconds = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${(ms / 1000).toFixed(1)} s`);

/** The results as Markdown: what was run, how each set-up did, and each problem's verdicts. */
export function benchmarkReport(results: RunResult[], meta: BenchmarkMeta, problems: readonly BenchmarkProblem[] = PROBLEMS): string {
  const summaries = summarize(results);
  const asked = problems.filter((p) => results.some((r) => r.problem === p.id));
  const repeats = Math.max(1, ...results.map((r) => r.repeat + 1));
  const lines = [
    "# Theoremis benchmark",
    "",
    `Replies from ${meta.source}, model ${meta.model.model}${meta.effort ? ` at ${meta.effort} effort` : ""}, ${new Date(meta.startedAt).toISOString().slice(0, 16).replace("T", " ")} UTC.`,
    `Each run was limited to ${meta.limits.requests} requests (${meta.limits.coordination} for the Chair and the Council), ${meta.limits.toolCalls} tool calls and ${Math.round(meta.limits.ms / 60_000)} minutes${meta.limits.tokens ? `, ${meta.limits.tokens.toLocaleString("en")} tokens` : ""}.`,
    `Lean was ${meta.facilities.lean ? "available" : "not available"}; the literature search was ${meta.facilities.literature ? "available" : "not available"}.`,
    `${asked.length} problems${repeats > 1 ? `, each run ${repeats} times` : ""}; ${results.length} runs${meta.halted ? `. It stopped before the end: ${meta.halted}` : ""}.`,
    "",
    "| Set-up | Correct | Invalid acceptances | False rejections | Backed | Verified | Requests | Tokens counted | Tokens estimated | Time | Correct per 100 requests |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map(
      (s) =>
        `| ${nameOfArchitecture(s.architecture)} | ${s.correct} of ${s.runs} | ${s.invalidAcceptances} | ${s.falseRejections} | ${s.backedCorrect} | ${s.verifiedRuns} | ${fixed(s.requests)} | ${thousands(s.reportedTokens)} | ${s.estimatedTokens ? `~${thousands(s.estimatedTokens)}` : "—"} | ${seconds(s.ms)} | ${fixed(s.correctPer100Requests)} |`,
    ),
    "",
    "Correct: the final verdict matched the known answer. Invalid acceptances: a false or open statement called true. Backed: correct verdicts resting on a finding the runtime settled (independently reviewed, or a confirmed counterexample). Verified: runs with a finding Lean accepted and an auditor found faithful. Requests, tokens and time are means per run; counted tokens are the provider's, estimated ones are for requests it gave no count for.",
    "",
    "## Verdicts by problem",
    "",
    `| Problem | Answer | ${summaries.map((s) => nameOfArchitecture(s.architecture)).join(" | ")} |`,
    `|---|---|${summaries.map(() => "---").join("|")}|`,
    ...asked.map((p) => {
      const cells = summaries.map((s) => {
        const runs = results.filter((r) => r.problem === p.id && r.architecture === s.architecture);
        return runs.map((r) => (r.verdict ? `${r.verdict}${r.correct ? "" : " ✗"}` : "none ✗")).join(", ") || "—";
      });
      return `| ${p.title} | ${p.truth} | ${cells.join(" | ")} |`;
    }),
  ];
  return lines.join("\n");
}

export interface BenchmarkProgress {
  index: number;
  total: number;
  problem: BenchmarkProblem;
  architecture: Architecture;
  repeat: number;
  /** Set when the run has finished. */
  result?: RunResult;
}

export interface BenchmarkOptions {
  problems: readonly BenchmarkProblem[];
  architectures: readonly Architecture[];
  model: ModelRef;
  effort?: string;
  /** The same for every run, so the set-ups compete on equal terms. */
  limits: BudgetLimits;
  settings: ResearchSettings;
  models: ModelInfo[];
  facilities: Facilities;
  /** Lean and the literature search, as the app provides them. */
  tools: Pick<AgentEnv, "lean" | "search" | "lookup">;
  /** Times to run each pair, to see how much results vary. */
  repeats?: number;
  inference?: InferenceManager;
  stopped?: () => boolean;
  /** Each request as it starts and ends, to cancel what is in flight when the benchmark is stopped. */
  onRequest?: (requestId: string, active: boolean) => void;
  /** Cancels requests still running when a run reaches its time limit. */
  cancelActive?: () => void;
  onProgress?: (progress: BenchmarkProgress) => void;
  now?: () => number;
}

export interface BenchmarkOutcome {
  results: RunResult[];
  /** Why it stopped before every pair was run: the person stopped it, or the provider couldn't go on. */
  halted?: string;
}

/** Stops that are the provider's or the app's, not the set-up's: such a run measures nothing. */
const NOT_MEASURED = new Set<StopReason["kind"]>(["user", "daily", "allowance", "rate-limit", "provider", "restart", "error"]);

/**
 * Runs every set-up on every problem, a problem at a time (so a benchmark stopped part-way still
 * compares the set-ups on the problems it reached). Each run works in a scratch document of its
 * own: the person's documents are never touched. A run the person stopped, or that the provider
 * couldn't serve (a daily limit, the plan's allowance, an error), isn't scored: the benchmark
 * stops there and says why, rather than count the provider's failure as a wrong answer.
 */
export async function runBenchmark(o: BenchmarkOptions): Promise<BenchmarkOutcome> {
  const now = o.now ?? Date.now;
  const repeats = Math.max(1, Math.floor(o.repeats ?? 1));
  const total = o.problems.length * o.architectures.length * repeats;
  const results: RunResult[] = [];
  const stoppedByPerson = { results, halted: "You stopped it." };
  let index = 0;
  for (let repeat = 0; repeat < repeats; repeat++) {
    for (const problem of o.problems) {
      for (const architecture of o.architectures) {
        if (o.stopped?.()) return stoppedByPerson;
        o.onProgress?.({ index, total, problem, architecture, repeat });
        const result = await runOne(o, problem, architecture, repeat, now);
        if (o.stopped?.()) return stoppedByPerson;
        if (NOT_MEASURED.has(result.stop)) return { results, halted: `${architecture.name} on “${problem.title}” couldn't finish: ${result.stopDetail ?? result.stop}` };
        results.push(result);
        o.onProgress?.({ index, total, problem, architecture, repeat, result });
        index += 1;
      }
    }
  }
  return { results };
}

async function runOne(o: BenchmarkOptions, problem: BenchmarkProblem, architecture: Architecture, repeat: number, now: () => number): Promise<RunResult> {
  const started = now();
  const request = benchmarkRequest(problem);
  let doc: Doc = {
    id: `benchmark-${problem.id}-${newId()}`,
    projectId: "benchmark",
    title: problem.title,
    lede: "",
    blocks: [{ id: newId(), source: problem.statement }],
    threads: [],
    revision: 1,
    createdAt: started,
    updatedAt: started,
    status: "open",
    pending: 0,
  };
  const transact: AgentEnv["transact"] = async (fn) => {
    const next = fn(doc);
    doc = next.doc;
    return next.result;
  };
  // The runtime loads when the benchmark first needs it, as it does for a session.
  const { newSession, runResearch } = await import("./orchestrator");
  const session = newSession({ mode: architecture.mode, model: o.model, effort: o.effort, limits: o.limits, leanReady: o.facilities.lean, now: started });
  const leanChecks: Parameters<typeof runResearch>[0]["leanChecks"] = [];
  const conversation: ChatMessage[] = [{ role: "user", content: request }];
  let reply = "";
  const seen = new Map<string, Map<string, string>>();
  await runResearch({
    session,
    doc: async () => doc,
    handles: new Handles(doc.blocks),
    environment: (agent) => {
      let mine = seen.get(agent.id);
      if (!mine) seen.set(agent.id, (mine = new Map()));
      return { transact, read: async () => doc, documents: [], ...o.tools, origin: { threadId: "benchmark", messageId: session.id }, seen: mine };
    },
    transact,
    conversation,
    request,
    images: [],
    facilities: o.facilities,
    models: o.models,
    settings: { ...o.settings, councilEscalation: architecture.escalation },
    attribution: { project: "benchmark", mode: "benchmark" },
    ...(architecture.team ? { team: architecture.team } : {}),
    ...(o.inference ? { inference: o.inference } : {}),
    record: (changes) => session.changes.push(...changes) - changes.length,
    leanChecks,
    stopped: () => o.stopped?.() ?? false,
    onRequest: o.onRequest ?? (() => {}),
    ...(o.cancelActive ? { cancelActive: o.cancelActive } : {}),
    onChange: () => {},
    onReply: (text) => (reply = text),
    now,
  });
  const leanProved = leanChecks.some((c) => c.outcome === "proved");
  const result = score({ problem, architecture: architecture.id, repeat, session, reply, leanProved, ms: Math.max(0, now() - started) });
  // A reply the provider never let anyone write measures the provider, not the set-up: the
  // Synthesizer's request failed, or every agent's did. Such a run isn't scored.
  const synthesizer = session.agents.find((a) => a.recruitedBy === "runtime" && a.role === "synthesizer");
  const team = session.agents.filter((a) => a.recruitedBy !== "runtime");
  const unserved = synthesizer?.state === "failed" ? synthesizer.error : team.length && team.every((a) => a.state === "failed") ? team[0].error : undefined;
  return unserved && !NOT_MEASURED.has(result.stop) ? { ...result, stop: "provider", stopDetail: unserved } : result;
}
