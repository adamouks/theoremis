// The benchmark as the app runs it (Settings, Benchmark): its state lives outside React, runs to
// the end or stops when asked, cancelling what is in flight, and keeps the results for the report.
// The scripted Generalist calls every claim true, which tests the bookkeeping and nothing else.

import { describe, expect, it } from "vitest";
import { InferenceManager, type Transport } from "../inference";
import type { ModelInfo } from "../types";
import { PROBLEMS, SHORT_SET } from "./benchmark";
import { benchmarkState, clearBenchmark, mostRequests, reportOf, startBenchmark, stopBenchmark } from "./benchmarkRun";
import { DEFAULT_RESEARCH } from "./budget";
import { scriptedTransport } from "./scripted";

const MODELS: ModelInfo[] = [{ provider: "chatgpt", id: "large", name: "Large", detail: null, vision: true, tools: true, efforts: [], defaultEffort: null }];

const yes = () => scriptedTransport({ agents: { Generalist: { report: "Proved. Verdict: true" } }, synthesis: "As the Generalist found.\n\nVerdict: true" });

const base = {
  architectures: ["generalist" as const],
  problems: "short" as const,
  requestsPerRun: 12,
  repeats: 1,
  model: { provider: "chatgpt" as const, model: "large" },
  settings: { ...DEFAULT_RESEARCH },
  models: MODELS,
  leanReady: false,
  tools: { lean: async () => Promise.reject(new Error("Lean isn't set up here.")) },
};

describe("running the benchmark in the app", () => {
  it("runs each chosen set-up on each problem, then keeps the results for the report", async () => {
    const running = startBenchmark({ ...base, inference: new InferenceManager({ transport: yes(), sleep: async () => {} }) });
    expect(benchmarkState()).toMatchObject({ running: true, stopping: false, problems: [...SHORT_SET], results: [] });
    // One at a time: a second start while one runs does nothing.
    await startBenchmark({ ...base, architectures: ["provers"] });
    await running;

    const s = benchmarkState();
    expect(s).toMatchObject({ running: false, stopping: false, choice: { architectures: ["generalist"], problems: "short", requestsPerRun: 12, repeats: 1 } });
    expect(s.current).toBeUndefined();
    expect(s.meta).toMatchObject({ source: "ChatGPT", model: { model: "large" }, limits: { requests: 12 }, facilities: { lean: false, literature: true } });
    expect(s.meta?.finishedAt).toBeDefined();
    expect(s.meta?.halted).toBeUndefined();
    expect(s.results.map((r) => r.problem)).toEqual([...SHORT_SET]);
    expect(s.results.every((r) => r.architecture === "generalist" && r.requests <= 12)).toBe(true);
    // Called true throughout: right on the true claims, an invalid acceptance on the rest.
    const asked = PROBLEMS.filter((p) => SHORT_SET.includes(p.id));
    expect(s.results.filter((r) => r.correct).map((r) => r.problem)).toEqual(asked.filter((p) => p.truth === "true").map((p) => p.id));
    expect(s.results.filter((r) => r.invalidAcceptance)).toHaveLength(asked.filter((p) => p.truth !== "true").length);
    expect(reportOf(s)).toContain("| Generalist alone | 2 of 6 | 4 | 0 |");
    expect(mostRequests(s.choice)).toBe(6 * 12);

    clearBenchmark();
    expect(benchmarkState()).toMatchObject({ results: [], problems: [], choice: { architectures: ["generalist"] } });
    expect(benchmarkState().meta).toBeUndefined();
    expect(reportOf(benchmarkState())).toBeNull();
  });

  it("stops when asked: what is in flight is cancelled, and the run it belonged to isn't counted", async () => {
    const transport = yes();
    let requests = 0;
    const stopsOnTheSecondRun: Transport = {
      stream(request) {
        requests += 1;
        // Each run is the Generalist's request and the synthesis: the third is the second run's.
        if (requests === 3) stopBenchmark();
        return transport.stream(request);
      },
    };
    const cancelled: string[] = [];
    await startBenchmark({ ...base, inference: new InferenceManager({ transport: stopsOnTheSecondRun, sleep: async () => {} }), cancel: (id) => void cancelled.push(id) });

    const s = benchmarkState();
    expect(s).toMatchObject({ running: false, stopping: false });
    expect(s.results.map((r) => r.problem)).toEqual(["fifth-powers"]);
    expect(s.meta?.halted).toBe("You stopped it.");
    expect(cancelled).toHaveLength(1);
    expect(reportOf(s)).toContain("It stopped before the end: You stopped it.");
  });

  it("measures nothing when no set-up is chosen", async () => {
    clearBenchmark();
    await startBenchmark({ ...base, architectures: [], inference: new InferenceManager({ transport: yes(), sleep: async () => {} }) });
    expect(benchmarkState()).toMatchObject({ running: false, results: [] });
    expect(benchmarkState().meta).toBeUndefined();
  });
});
