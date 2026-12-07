// The benchmark as Theoremis runs it (Settings, Benchmark): with the model chosen in the composer,
// Lean and the literature search as the collaborator has them, and the app's own inference, so the
// daily limits and the usage record count every request. Its state lives outside React, so a
// benchmark goes on with Settings closed; the results are kept on this computer, so the report can
// still be copied after Theoremis restarts.

import { useSyncExternalStore } from "react";
import type { AgentEnv } from "../agent";
import { api, errorMessage } from "../api";
import type { InferenceManager } from "../inference";
import { PROVIDER_LABELS, type ModelInfo, type ModelRef } from "../types";
import { ARCHITECTURES, benchmarkReport, PROBLEMS, runBenchmark, SHORT_SET, type ArchitectureId, type BenchmarkMeta, type RunResult } from "./benchmark";
import { limitsFrom, type ResearchSettings } from "./budget";

export type ProblemSet = "short" | "all";

/** What to run: which set-ups, on which problems, with how many requests a run. */
export interface BenchmarkChoice {
  architectures: ArchitectureId[];
  problems: ProblemSet;
  requestsPerRun: number;
  repeats: number;
}

export interface BenchmarkState {
  running: boolean;
  /** Stop was asked for: what is in flight is being cancelled. */
  stopping: boolean;
  /** The run in progress, counted from 1. */
  current?: { run: number; total: number; problem: string; architecture: string };
  results: RunResult[];
  /** The problems the results are about, by id. */
  problems: string[];
  meta?: BenchmarkMeta;
  /** The choice last run, or the default. */
  choice: BenchmarkChoice;
}

export interface BenchmarkStart extends BenchmarkChoice {
  model: ModelRef;
  effort?: string;
  settings: ResearchSettings;
  models: ModelInfo[];
  leanReady: boolean;
  /** The app's own unless given, as in tests. */
  inference?: InferenceManager;
  tools?: Pick<AgentEnv, "lean" | "search" | "lookup">;
  cancel?: (requestId: string) => void;
}

/** Fewer, and a team of three can't be given its minimum and a synthesis. */
export const MIN_REQUESTS_PER_RUN = 12;
export const MAX_REQUESTS_PER_RUN = 1000;
export const MAX_REPEATS = 10;

const DEFAULT_CHOICE: BenchmarkChoice = { architectures: ARCHITECTURES.map((a) => a.id), problems: "short", requestsPerRun: 40, repeats: 1 };
const KEY = "theoremis.benchmark";

export function problemsOf(set: ProblemSet) {
  return set === "short" ? PROBLEMS.filter((p) => SHORT_SET.includes(p.id)) : [...PROBLEMS];
}

/** The most requests a benchmark can make: every run may use its whole allowance, and no more. */
export function mostRequests(c: BenchmarkChoice): number {
  return c.architectures.length * problemsOf(c.problems).length * c.repeats * c.requestsPerRun;
}

function storage(): Storage | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function load(): BenchmarkState {
  const empty: BenchmarkState = { running: false, stopping: false, results: [], problems: [], choice: DEFAULT_CHOICE };
  try {
    const raw = storage()?.getItem(KEY);
    if (!raw) return empty;
    const saved = JSON.parse(raw) as Partial<BenchmarkState>;
    const choice = { ...DEFAULT_CHOICE, ...saved.choice };
    if (!saved.meta || !Array.isArray(saved.results) || !Array.isArray(saved.problems)) return { ...empty, choice };
    // A benchmark still running when Theoremis closed ended there.
    const meta = saved.meta.finishedAt ? saved.meta : { ...saved.meta, halted: saved.meta.halted ?? "Theoremis closed before it finished." };
    return { ...empty, results: saved.results, problems: saved.problems, meta, choice };
  } catch {
    return empty;
  }
}

function save() {
  try {
    const { results, problems, meta, choice } = state;
    storage()?.setItem(KEY, JSON.stringify({ results, problems, meta, choice }));
  } catch {
    // Kept until Theoremis closes.
  }
}

let state = load();
const listeners = new Set<() => void>();
let stopAsked = false;
const inFlight = new Set<string>();
let cancelRequest: (requestId: string) => void = (id) => void api.cancelChat(id);

function update(next: Partial<BenchmarkState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function cancelInFlight() {
  for (const id of inFlight) cancelRequest(id);
}

/**
 * Runs the benchmark to the end, or until stopped or the provider can't go on, then keeps the
 * results. Every run gets the same limits: the research settings, with `requestsPerRun` requests.
 */
export async function startBenchmark(o: BenchmarkStart): Promise<void> {
  if (state.running) return;
  const choice: BenchmarkChoice = { architectures: o.architectures, problems: o.problems, requestsPerRun: o.requestsPerRun, repeats: o.repeats };
  const problems = problemsOf(o.problems);
  const architectures = ARCHITECTURES.filter((a) => o.architectures.includes(a.id));
  if (!architectures.length) return;
  const limits = limitsFrom({ ...o.settings, requests: o.requestsPerRun });
  const facilities = { lean: o.leanReady, literature: true };
  const meta: BenchmarkMeta = { source: PROVIDER_LABELS[o.model.provider], model: o.model, ...(o.effort ? { effort: o.effort } : {}), limits, startedAt: Date.now(), facilities };
  stopAsked = false;
  inFlight.clear();
  cancelRequest = o.cancel ?? ((id) => void api.cancelChat(id));
  update({ running: true, stopping: false, current: undefined, results: [], problems: problems.map((p) => p.id), meta, choice });
  save();

  let halted: string | undefined;
  try {
    ({ halted } = await runBenchmark({
      problems,
      architectures,
      model: o.model,
      ...(o.effort ? { effort: o.effort } : {}),
      limits,
      settings: o.settings,
      models: o.models,
      facilities,
      tools: o.tools ?? { lean: (code) => api.leanCheck(code), search: (query) => api.searchLiterature(query), lookup: (id) => api.lookupReference(id) },
      repeats: o.repeats,
      ...(o.inference ? { inference: o.inference } : {}),
      stopped: () => stopAsked,
      onRequest: (id, active) => void (active ? inFlight.add(id) : inFlight.delete(id)),
      cancelActive: cancelInFlight,
      onProgress: (p) => {
        if (!p.result) return update({ current: { run: p.index + 1, total: p.total, problem: p.problem.title, architecture: p.architecture.name } });
        update({ results: [...state.results, p.result] });
        save();
      },
    }));
  } catch (err) {
    halted = errorMessage(err);
  }
  update({ running: false, stopping: false, current: undefined, meta: { ...meta, finishedAt: Date.now(), ...(halted ? { halted } : {}) } });
  save();
}

/** Stops the benchmark: the run in progress is cancelled and not scored. */
export function stopBenchmark() {
  if (!state.running || stopAsked) return;
  stopAsked = true;
  update({ stopping: true });
  cancelInFlight();
}

/** Forgets the results, keeping the choice. */
export function clearBenchmark() {
  if (state.running) return;
  update({ results: [], problems: [], meta: undefined });
  save();
}

/** The results as a Markdown report, once there are any. */
export function reportOf(s: BenchmarkState): string | null {
  if (!s.meta || !s.results.length) return null;
  return benchmarkReport(
    s.results,
    s.meta,
    PROBLEMS.filter((p) => s.problems.includes(p.id)),
  );
}

export function benchmarkState(): BenchmarkState {
  return state;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

export function useBenchmark(): BenchmarkState {
  return useSyncExternalStore(subscribe, benchmarkState);
}
