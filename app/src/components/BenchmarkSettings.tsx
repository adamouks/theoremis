// Settings, Benchmark: runs the five set-ups on claims whose answers are known, with the model
// chosen in the composer, and shows how each did. The benchmark itself is in
// lib/research/benchmark.ts; this runs it through the app and keeps going with Settings closed.

import { useState } from "react";
import { effortLabel } from "../lib/effort";
import { ARCHITECTURES, summarize, type ArchitectureId } from "../lib/research/benchmark";
import {
  clearBenchmark,
  MAX_REPEATS,
  MAX_REQUESTS_PER_RUN,
  MIN_REQUESTS_PER_RUN,
  mostRequests,
  problemsOf,
  reportOf,
  startBenchmark,
  stopBenchmark,
  useBenchmark,
  type BenchmarkChoice,
  type ProblemSet,
} from "../lib/research/benchmarkRun";
import type { ResearchSettings } from "../lib/research/budget";
import { callsTools, PROVIDER_LABELS, type ModelInfo, type ModelRef } from "../lib/types";
import { formatTokens } from "../lib/usage";
import { Button } from "./ui/button";
import { Segmented } from "./ui/segmented";

interface Props {
  /** The model chosen in the composer, and what the provider says about it. */
  model: ModelRef | null;
  info: ModelInfo | undefined;
  effort?: string;
  /** The research limits as the section above has them, or what is wrong with them. */
  research: ResearchSettings | string;
  models: ModelInfo[];
  leanReady: boolean;
}

function whole(text: string, low: number, high: number, what: string): number | string {
  const t = text.trim().replace(/[,_\s]/g, "");
  if (!/^\d+$/.test(t)) return `${what} must be a whole number.`;
  const n = Number(t);
  return n < low || n > high ? `${what} must be between ${low} and ${high.toLocaleString("en")}.` : n;
}

const seconds = (ms: number) => (ms >= 60_000 ? `${(ms / 60_000).toFixed(1)} min` : `${Math.round(ms / 1000)} s`);
const mean = (n: number) => (n >= 10 || Number.isInteger(n) ? String(Math.round(n)) : n.toFixed(1));

export function BenchmarkSection({ model, info, effort, research, models, leanReady }: Props) {
  const state = useBenchmark();
  const [architectures, setArchitectures] = useState<ArchitectureId[]>(state.choice.architectures);
  const [problems, setProblems] = useState<ProblemSet>(state.choice.problems);
  const [perRun, setPerRun] = useState(String(state.choice.requestsPerRun));
  const [repeats, setRepeats] = useState(String(state.choice.repeats));
  const [copied, setCopied] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const requests = whole(perRun, MIN_REQUESTS_PER_RUN, MAX_REQUESTS_PER_RUN, "Requests per run");
  const times = whole(repeats, 1, MAX_REPEATS, "Repeats");
  const choice: BenchmarkChoice | null = typeof requests === "number" && typeof times === "number" ? { architectures, problems, requestsPerRun: requests, repeats: times } : null;
  const modelName = model ? (info?.name ?? model.model) : "";
  const blocked = !model
    ? models.length
      ? "Choose a model in the composer first."
      : "Connect a model above first."
    : !callsTools(info)
      ? `${modelName} can’t call tools, which every set-up needs. Choose another model in the composer.`
      : typeof research === "string"
        ? research
        : typeof requests === "string"
          ? requests
          : typeof times === "string"
            ? times
            : !architectures.length
              ? "Choose at least one set-up."
              : null;

  const toggle = (id: ArchitectureId, on: boolean) =>
    setArchitectures((list) => ARCHITECTURES.map((a) => a.id).filter((a) => (a === id ? on : list.includes(a))));

  const run = () => {
    if (blocked || !choice || !model || typeof research === "string") return;
    setError(null);
    setConfirming(false);
    void startBenchmark({ ...choice, model, ...(effort ? { effort } : {}), settings: research, models, leanReady });
  };

  const copy = async () => {
    const report = reportOf(state);
    if (!report) return;
    try {
      await navigator.clipboard.writeText(report);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1500);
    } catch {
      setError("Couldn’t copy the report.");
    }
  };

  const summaries = summarize(state.results);
  const asked = state.meta;
  const done = state.results.length;

  return (
    <section className="settings-section">
      <h3>Benchmark</h3>
      <p className="settings-section__lede">
        Whether working together does better mathematics, measured rather than assumed: each set-up decides claims whose answers are known, with the same model, effort, tools and limits.
        Every run is a session in a scratch document, so your documents aren’t touched.
      </p>

      {/* Fixed while a benchmark runs: the results are of what was chosen when it started. */}
      <fieldset className="bench-form" disabled={state.running} aria-label="What to run">
        <fieldset className="bench-setups">
          <legend>Set-ups</legend>
          {ARCHITECTURES.map((a) => (
            <label key={a.id} className="bench-setup">
              <input type="checkbox" checked={architectures.includes(a.id)} onChange={(e) => toggle(a.id, e.target.checked)} />
              <span className="bench-setup__text">
                <span className="bench-setup__name">{a.name}</span>
                <span className="bench-setup__note">{a.description}</span>
              </span>
            </label>
          ))}
        </fieldset>

        <div className="setting-row">
          <div className="setting-row__text">
            <span className="setting-row__name">Problems</span>
            <span className="setting-row__note">True claims, false ones close to a theorem, and open problems.</span>
          </div>
          <Segmented
            label="Problems"
            size="sm"
            value={problems}
            onChange={setProblems}
            options={[
              { value: "short", label: `${problemsOf("short").length} problems` },
              { value: "all", label: `All ${problemsOf("all").length}` },
            ]}
          />
        </div>

        <div className="field-grid">
          <label className="field">
            <span>Requests per run</span>
            <input inputMode="numeric" spellCheck={false} value={perRun} onChange={(e) => setPerRun(e.target.value)} />
            <small>The same for every set-up. The other limits are the ones above.</small>
          </label>
          <label className="field">
            <span>Repeats</span>
            <input inputMode="numeric" spellCheck={false} value={repeats} onChange={(e) => setRepeats(e.target.value)} />
            <small>Runs of each set-up on each problem, to see how much results vary.</small>
          </label>
        </div>
      </fieldset>

      {!state.running && (
        <p className="bench-line">
          {blocked ??
            `At most ${mostRequests(choice as BenchmarkChoice).toLocaleString("en")} requests to ${PROVIDER_LABELS[(model as ModelRef).provider]} ${modelName}${effort ? ` at ${effortLabel(effort).toLowerCase()} effort` : ""}, counted toward the daily limits; fewer in practice, since a run ends when its team is done.${leanReady ? "" : " Lean isn’t set up, so nothing can be formally verified."}`}
        </p>
      )}

      <div className="bench-actions">
        {state.running ? (
          <Button variant="outline" size="sm" onClick={stopBenchmark} disabled={state.stopping}>
            {state.stopping ? "Stopping…" : "Stop"}
          </Button>
        ) : (
          <Button size="sm" onClick={run} disabled={!!blocked}>
            Run benchmark
          </Button>
        )}
        {!state.running && done > 0 && <span className="bench-actions__note">Running it again replaces these results.</span>}
      </div>

      {state.running && (
        <div className="bench-progress" role="status" aria-live="polite">
          <span>
            {state.stopping
              ? "Cancelling the run in progress. It won’t be counted."
              : state.current
                ? `Run ${state.current.run} of ${state.current.total}: ${state.current.architecture} on “${state.current.problem}”`
                : "Starting…"}
          </span>
          {state.current && (
            <span className="usage-windows__bar" role="progressbar" aria-valuemin={0} aria-valuemax={state.current.total} aria-valuenow={done} aria-label="Runs finished">
              <span style={{ width: `${(100 * done) / state.current.total}%` }} />
            </span>
          )}
        </div>
      )}

      {error && <p className="dialog__error">{error}</p>}

      {asked && (
        <div className="bench-results">
          <p className="bench-line">
            {asked.source} {models.find((m) => m.provider === asked.model.provider && m.id === asked.model.model)?.name ?? asked.model.model}
            {asked.effort ? ` at ${effortLabel(asked.effort).toLowerCase()} effort` : ""}, {state.problems.length} problems, {asked.limits.requests} requests a run, started{" "}
            {new Date(asked.startedAt).toLocaleString(undefined, { day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}.
            {!state.running && asked.halted ? ` ${asked.halted}` : ""}
          </p>
          {summaries.length > 0 ? (
            <div className="bench-table">
              <table className="usage-table">
                <thead>
                  <tr>
                    <th scope="col">Set-up</th>
                    <th scope="col">Correct</th>
                    <th scope="col">Invalid acceptances</th>
                    <th scope="col">Backed</th>
                    <th scope="col">Requests</th>
                    <th scope="col">Tokens</th>
                    <th scope="col">Time</th>
                  </tr>
                </thead>
                <tbody>
                  {summaries.map((s) => (
                    <tr key={s.architecture}>
                      <th scope="row">{ARCHITECTURES.find((a) => a.id === s.architecture)?.name}</th>
                      <td>
                        {s.correct}
                        <span className="usage-table__aside"> of {s.runs}</span>
                      </td>
                      <td>{s.invalidAcceptances}</td>
                      <td>{s.backedCorrect}</td>
                      <td>{mean(s.requests)}</td>
                      <td>{s.reportedTokens ? formatTokens(s.reportedTokens) : s.estimatedTokens ? `~${formatTokens(s.estimatedTokens)}` : "—"}</td>
                      <td>{seconds(s.ms)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
              <p className="bench-caption">
                Correct: the verdict matched the known answer. Invalid acceptances: a false or open claim called true. Backed: correct, and resting on a finding someone other than its author
                confirmed. Requests, tokens and time are means per run.
              </p>
            </div>
          ) : (
            !state.running && <p className="usage-empty">No run finished.</p>
          )}
          {!state.running && (
            <div className="usage-clear">
              {confirming ? (
                <>
                  <span>Clear the results? The report goes with them.</span>
                  <Button variant="outline" size="sm" onClick={() => setConfirming(false)}>
                    Keep them
                  </Button>
                  <Button
                    variant="destructive"
                    size="sm"
                    onClick={() => {
                      clearBenchmark();
                      setConfirming(false);
                    }}
                  >
                    Clear them
                  </Button>
                </>
              ) : (
                <>
                  {done > 0 && (
                    <Button variant="outline" size="sm" onClick={() => void copy()}>
                      {copied ? "Copied" : "Copy report"}
                    </Button>
                  )}
                  <button type="button" className="link-button" onClick={() => setConfirming(true)}>
                    Clear the results
                  </button>
                </>
              )}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
