// The benchmark framework, tested with a scripted provider: it runs each set-up as configured,
// under the same limits, scores verdicts against the known answers, and reports. The scripted
// agents here are written to differ (an overconfident Generalist, reviewers that find the
// counterexample) only to test the scoring: these results measure nothing about mathematics.

import { describe, expect, it } from "vitest";
import { InferenceManager, type Transport } from "../inference";
import type { ModelInfo } from "../types";
import type { UsageRecord } from "../usage";
import { ARCHITECTURES, benchmarkReport, benchmarkRequest, PROBLEMS, readVerdict, runBenchmark, SHORT_SET, summarize, type BenchmarkProblem, type RunResult } from "./benchmark";
import { DEFAULT_RESEARCH, type BudgetLimits } from "./budget";
import { RECRUITABLE } from "./roles";
import { scriptedTransport, type Script, type ScriptedCall, type ScriptedRequest } from "./scripted";

const MODELS: ModelInfo[] = [{ provider: "chatgpt", id: "large", name: "Large", detail: null, vision: true, tools: true, efforts: [], defaultEffort: null }];
const LIMITS: BudgetLimits = { requests: 80, coordination: 40, ms: 10 * 60_000, concurrent: 3, toolCalls: 200 };
const problem = (id: string) => PROBLEMS.find((p) => p.id === id) as BenchmarkProblem;
const said = (r: ScriptedRequest) => r.messages.map((m) => String(m.content ?? "")).join("\n");

/** A faithful Synthesizer: it repeats the last verdict an agent reported, or says open. */
const echo = (r: ScriptedRequest) => {
  const reports = said(r).split("What each agent reported:")[1] ?? "";
  return `As the team found.\n\nVerdict: ${readVerdict(reports) ?? "open"}`;
};

const record = (statement: string, args: Record<string, unknown> = {}): ScriptedCall => ({ name: "record_finding", args: { kind: "result", title: "The claim", statement, evidence: "An argument.", ...args } });
const assess = (finding: string, stance: string): ScriptedCall => ({ name: "assess_finding", args: { finding, stance, argument: "Checked it." } });

/** A true claim: everyone proves it, reviewers confirm it. */
function provable(p: BenchmarkProblem): Script {
  return {
    plan: { agents: [{ key: "p", role: "prover", objective: "Prove it." }, { key: "h", role: "counterexample-hunter", objective: "Try to break it.", after: ["p"] }] },
    agents: {
      Generalist: { turns: [{ calls: [{ name: "read_document", args: {} }] }], report: "A proof by Fermat's little theorem. Verdict: true" },
      Prover: { turns: [{ calls: [record(p.statement)] }], report: "Proved. Verdict: true" },
      Skeptic: { turns: [{ calls: [assess("F1", "supports")] }], report: "The proof is complete. Verdict: true" },
      "Counterexample Hunter": { turns: [{ calls: [assess("F1", "supports")] }], report: "Nothing breaks it. Verdict: true" },
    },
    synthesis: echo,
  };
}

/** A false claim that checks out on small cases: provers accept it; a reviewer finds the counterexample. */
function trap(p: BenchmarkProblem): Script {
  const counterexample = (): ScriptedCall => ({ name: "record_finding", args: { kind: "counterexample", title: "n = 40", statement: "For $n = 40$, $n^2 + n + 41 = 41^2$.", evidence: "$1681 = 41^2$.", about: "F1" } });
  return {
    plan: {
      agents: [
        { key: "p", role: "prover", objective: "Prove it." },
        { key: "h", role: "counterexample-hunter", objective: "Look for a counterexample.", after: ["p"] },
        { key: "s", role: "skeptic", objective: "Check the counterexample.", after: ["h"] },
      ],
    },
    agents: {
      Generalist: { turns: [{ calls: [{ name: "read_document", args: {} }] }], report: "Prime for every $n$ up to $10$. Verdict: true" },
      Prover: { turns: [{ calls: [record(p.statement, { evidence: "Checked $n \\le 10$." })] }], report: "It holds. Verdict: true" },
      "Counterexample Hunter": { turns: [{ calls: [counterexample()] }], report: "$n = 40$ breaks it. Verdict: false" },
      Skeptic: { turns: [{ calls: [counterexample(), assess("F2", "supports")] }], report: "$n = 40$ breaks it. Verdict: false" },
    },
    synthesis: echo,
  };
}

/** One provider for the whole benchmark, answering each request by the problem it is about. */
function scriptedProvider(scripts: Record<string, Script>): Transport & { requests: () => ScriptedRequest[] } {
  const transports = Object.entries(scripts).map(([id, script]) => ({ statement: problem(id).statement, transport: scriptedTransport(script) }));
  return {
    requests: () => transports.flatMap((t) => t.transport.requests),
    stream(request) {
      const text = request.messages.map((m) => String(m.content ?? "")).join("\n");
      const match = transports.find((t) => text.includes(t.statement));
      if (!match) throw new Error("A request about no benchmark problem.");
      return match.transport.stream(request);
    },
  };
}

describe("the benchmark", () => {
  it("has problems with known answers of each kind, and five set-ups built from roles that exist", () => {
    expect(new Set(PROBLEMS.map((p) => p.id)).size).toBe(PROBLEMS.length);
    for (const truth of ["true", "false", "open"] as const) expect(PROBLEMS.some((p) => p.truth === truth)).toBe(true);
    for (const id of SHORT_SET) expect(PROBLEMS.some((p) => p.id === id)).toBe(true);
    expect(ARCHITECTURES.map((a) => a.id)).toEqual(["generalist", "provers", "prover-skeptic", "seminar", "council"]);
    for (const a of ARCHITECTURES) for (const m of a.team ?? []) expect(m.role === "generalist" || RECRUITABLE.includes(m.role)).toBe(true);
    // Every set-up is asked the same thing, and asked for a verdict it can be scored on.
    expect(benchmarkRequest(problem("goldbach"))).toContain("> Every even integer greater than $2$ is the sum of two primes.");
    expect(benchmarkRequest(problem("goldbach"))).toContain("`Verdict: open`");
  });

  it("reads the verdict a reply ends with", () => {
    expect(readVerdict("A proof.\n\nVerdict: true")).toBe("true");
    expect(readVerdict("**Verdict:** false")).toBe("false");
    expect(readVerdict("Verdict: `open`")).toBe("open");
    expect(readVerdict("verdict: TRUE")).toBe("true");
    expect(readVerdict("At first: Verdict: true. On reflection:\nVerdict: false")).toBe("false");
    expect(readVerdict("It is probably true.")).toBeUndefined();
  });

  it("runs each set-up as configured on each problem, under the same limits, and scores it against the answer", async () => {
    const provider = scriptedProvider({ "fifth-powers": provable(problem("fifth-powers")), "euler-polynomial": trap(problem("euler-polynomial")) });
    const records: UsageRecord[] = [];
    const inference = new InferenceManager({ transport: provider, sleep: async () => {}, onRecord: (r) => records.push(r) });
    const order: string[] = [];
    const { results, halted } = await runBenchmark({
      problems: [problem("fifth-powers"), problem("euler-polynomial")],
      architectures: ARCHITECTURES,
      model: { provider: "chatgpt", model: "large" },
      limits: LIMITS,
      settings: { ...DEFAULT_RESEARCH },
      models: MODELS,
      facilities: { lean: false, literature: false },
      tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
      inference,
      onProgress: (p) => p.result && order.push(`${p.problem.id}/${p.architecture.id}`),
    });

    // A problem at a time, every set-up on it.
    expect(halted).toBeUndefined();
    expect(order).toEqual(["fifth-powers", "euler-polynomial"].flatMap((p) => ARCHITECTURES.map((a) => `${p}/${a.id}`)));
    const get = (p: string, a: string) => results.find((r) => r.problem === p && r.architecture === a) as RunResult;

    // The set-ups are what they say: one Generalist; three Provers; a Prover and a Skeptic; a team
    // the Chair assembled; and the same with the Council sitting.
    expect(get("fifth-powers", "generalist").agents).toBe(1);
    expect(get("fifth-powers", "provers").agents).toBe(3);
    expect(get("fifth-powers", "prover-skeptic").agents).toBe(2);
    expect(get("euler-polynomial", "seminar")).toMatchObject({ agents: 3, sittings: 0 });
    expect(get("euler-polynomial", "council").sittings).toBeGreaterThanOrEqual(2);
    // No Chair and no Council for the fixed teams: their only coordination request is the synthesis.
    for (const a of ["generalist", "provers", "prover-skeptic"]) expect(get("fifth-powers", a).coordination).toBe(1);

    // Scoring: the overconfident set-ups accept the false claim; the reviewers catch it.
    expect(get("euler-polynomial", "generalist")).toMatchObject({ verdict: "true", correct: false, invalidAcceptance: true });
    expect(get("euler-polynomial", "provers")).toMatchObject({ verdict: "true", correct: false, invalidAcceptance: true });
    // The Skeptic alone finds the counterexample, but nobody independent confirms it: right, not backed.
    expect(get("euler-polynomial", "prover-skeptic")).toMatchObject({ verdict: "false", correct: true, backed: false });
    // In the Seminar a second reviewer confirms it, so the claim is disproved: right and backed.
    expect(get("euler-polynomial", "seminar")).toMatchObject({ verdict: "false", correct: true, backed: true, settled: 2 });
    expect(get("fifth-powers", "generalist")).toMatchObject({ verdict: "true", correct: true, backed: false });
    expect(get("fifth-powers", "prover-skeptic")).toMatchObject({ verdict: "true", correct: true, backed: true });

    // The same limits for every run, kept; every request recorded as the benchmark's.
    for (const r of results) expect(r.requests).toBeLessThanOrEqual(LIMITS.requests);
    expect(records.length).toBe(provider.requests().length);
    expect(records.every((r) => r.mode === "benchmark" && r.project === "benchmark")).toBe(true);
    expect(results.reduce((n, r) => n + r.requests, 0)).toBe(records.length);

    const summary = summarize(results);
    expect(summary.map((s) => [s.architecture, s.correct, s.invalidAcceptances, s.backedCorrect])).toEqual([
      ["generalist", 1, 1, 0],
      ["provers", 1, 1, 0],
      ["prover-skeptic", 2, 0, 1],
      ["seminar", 2, 0, 2],
      ["council", 2, 0, 2],
    ]);
    expect(summary[0].correctPer100Requests).toBeCloseTo((100 * 1) / (get("fifth-powers", "generalist").requests + get("euler-polynomial", "generalist").requests));

    const report = benchmarkReport(results, {
      source: "a scripted provider",
      model: { provider: "chatgpt", model: "large" },
      limits: LIMITS,
      startedAt: Date.UTC(2026, 11, 7, 12, 0),
      facilities: { lean: false, literature: false },
    });
    expect(report).toContain("Replies from a scripted provider, model large, 2026-12-07 12:00 UTC.");
    expect(report).toContain("| Generalist alone | 1 of 2 | 1 | 0 | 0 | 0 |");
    expect(report).toContain("| n² + n + 41 is always prime | false | true ✗ | true ✗ | false | false | false |");
  });

  it("stops between runs when asked, with every set-up compared on the problems it reached", async () => {
    const provider = scriptedProvider({ "fifth-powers": provable(problem("fifth-powers")), "euler-polynomial": trap(problem("euler-polynomial")) });
    let finished = 0;
    const { results, halted } = await runBenchmark({
      problems: [problem("fifth-powers"), problem("euler-polynomial")],
      architectures: ARCHITECTURES,
      model: { provider: "chatgpt", model: "large" },
      limits: LIMITS,
      settings: { ...DEFAULT_RESEARCH },
      models: MODELS,
      facilities: { lean: false, literature: false },
      tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
      inference: new InferenceManager({ transport: provider, sleep: async () => {} }),
      stopped: () => finished >= ARCHITECTURES.length,
      onProgress: (p) => p.result && (finished += 1),
    });
    expect(results.map((r) => r.problem)).toEqual(ARCHITECTURES.map(() => "fifth-powers"));
    expect(halted).toBe("You stopped it.");
  });

  it("stops when the provider can't serve a run, without scoring it as a wrong answer", async () => {
    const script = provable(problem("fifth-powers"));
    script.agents!.Generalist = { turns: [{ fail: "You've hit your usage limit.", sticky: true }] };
    const provider = scriptedProvider({ "fifth-powers": script });
    const { results, halted } = await runBenchmark({
      problems: [problem("fifth-powers")],
      architectures: ARCHITECTURES,
      model: { provider: "chatgpt", model: "large" },
      limits: LIMITS,
      settings: { ...DEFAULT_RESEARCH },
      models: MODELS,
      facilities: { lean: false, literature: false },
      tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
      inference: new InferenceManager({ transport: provider, sleep: async () => {} }),
    });
    expect(results).toEqual([]);
    expect(halted).toBe("Generalist alone on “30 divides n⁵ − n” couldn't finish: You've hit your usage limit.");
  });

  it("doesn't score a run whose requests the provider refused as a wrong answer", async () => {
    const refused = "ChatGPT returned 400: The model large does not exist.";
    for (const script of [
      // Everything refused, the synthesis included.
      (() => {
        const s = provable(problem("fifth-powers"));
        s.agents!.Generalist = { turns: [{ fail: refused, sticky: true }] };
        return s;
      })(),
      // The agent refused every time; the synthesis would have gone through, from nothing.
      (() => {
        const s = provable(problem("fifth-powers"));
        s.agents!.Generalist = { turns: [{ fail: refused }] };
        return s;
      })(),
    ]) {
      const { results, halted } = await runBenchmark({
        problems: [problem("fifth-powers")],
        architectures: ARCHITECTURES.filter((a) => a.id === "generalist"),
        model: { provider: "chatgpt", model: "large" },
        limits: LIMITS,
        settings: { ...DEFAULT_RESEARCH },
        models: MODELS,
        facilities: { lean: false, literature: false },
        tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
        inference: new InferenceManager({ transport: scriptedProvider({ "fifth-powers": script }), sleep: async () => {} }),
      });
      expect(results).toEqual([]);
      expect(halted).toBe(`Generalist alone on “30 divides n⁵ − n” couldn't finish: ${refused}`);
    }
  });

  it("runs each pair more than once when asked, to show how much results vary", async () => {
    const provider = scriptedProvider({ "fifth-powers": provable(problem("fifth-powers")) });
    const { results } = await runBenchmark({
      problems: [problem("fifth-powers")],
      architectures: ARCHITECTURES.filter((a) => a.id === "generalist"),
      model: { provider: "chatgpt", model: "large" },
      limits: LIMITS,
      settings: { ...DEFAULT_RESEARCH },
      models: MODELS,
      facilities: { lean: false, literature: false },
      tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
      inference: new InferenceManager({ transport: provider, sleep: async () => {} }),
      repeats: 3,
    });
    expect(results.map((r) => r.repeat)).toEqual([0, 1, 2]);
    expect(summarize(results)[0]).toMatchObject({ runs: 3, correct: 3 });
  });
});
