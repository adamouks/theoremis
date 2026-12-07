// The loop behind every agent that uses tools: the Generalist in Auto mode, and each research
// agent. Ask the model, run the tools it calls on the document as it is then, send the results
// back, and repeat until it answers without calling one. Requests go through the inference
// manager, which queues them for the provider, holds them to the session's budget, retries
// transient failures and measures them.
//
// Within a round, consecutive calls to tools that only read or compute run at the same time;
// a call identical to an earlier one to a deterministic tool gets the earlier result rather
// than running again; and an agent whose rounds bring nothing new is stopped early.

import type { ToolOutcome } from "./agent";
import { inference as appInference, ProviderStopped, Refused, type InferenceManager } from "./inference";
import type { BudgetLedger, StopReason } from "./research/budget";
import type { AgentChange, AgentStep, ChatMessage, ModelRef, StoredLeanCheck, ToolCall, ToolSpec } from "./types";
import type { Attribution, UsageRecord } from "./usage";

/** What the model thought along the way. */
export interface Mind {
  reasoning: string;
  /** Milliseconds spent reasoning: in each round, from the request to its last reasoning. */
  thought: number;
}

/** Tools that give the same answer to the same call, so a repeat needn't run again. */
const DETERMINISTIC = new Set(["compute", "check_lean", "check_graph", "check_drawing", "search_literature"]);

/** Rounds in a row with nothing new (only repeats, or refused tools) before an agent is stopped. */
const STALL_ROUNDS = 2;

export interface Loop {
  model: ModelRef;
  effort?: string;
  /** The conversation so far. The model's turns and the tools' results are added to it. */
  history: ChatMessage[];
  tools: ToolSpec[];
  /** Runs one tool call. Never throws. */
  run: (call: ToolCall) => Promise<ToolOutcome>;
  /** Tools whose calls may run at the same time as each other. */
  readOnly?: ReadonlySet<string>;
  /** Where its steps go, as they happen. */
  steps: AgentStep[];
  /** Keeps its changes to the document, for Undo, and says where in the reply's changes they start. */
  record: (changes: AgentChange[]) => number;
  leanChecks: StoredLeanCheck[];
  mind: Mind;
  maxRounds: number;
  /** Who the requests serve, for the usage record. */
  attribution: Attribution;
  inference?: InferenceManager;
  /** The research session's budget, when there is one. */
  budget?: BudgetLedger;
  /** The Chair's and the Council's requests count against the coordination share. */
  coordination?: boolean;
  cacheKey?: string;
  /** Each request's usage, as it is measured. */
  onRecord?: (record: UsageRecord) => void;
  /** Asked to stop: it finishes the tool it is running, then stops. */
  stopped: () => boolean;
  /** Asked before each round: a new objective to take up, or to stop as retired or suspended. */
  control?: () => { redirect?: string; halt?: "retired" | "suspended" } | undefined;
  /** Each request as it starts and ends, so Stop can cancel it. */
  onRequest: (requestId: string, active: boolean) => void;
  /** Text or reasoning arrived: repaint soon. */
  onStream: () => void;
  /** A step started or finished: write it now. */
  onStep: () => void;
}

export type LoopEnd = "done" | "stopped" | "limit" | "stalled" | "retired" | "suspended" | "refused" | "provider";

export interface LoopResult {
  end: LoopEnd;
  /** What the model said in its last turn. */
  said: string;
  /** Rounds it took. */
  rounds: number;
  /** For refused and provider: why. */
  reason?: StopReason;
}

/** Runs the loop. Returns how it ended and what the model said in its last turn. */
export async function agentLoop(o: Loop): Promise<LoopResult> {
  const manager = o.inference ?? appInference;
  const readOnly = o.readOnly ?? new Set<string>();
  const earlier = new Map<string, ToolOutcome>();
  let said = "";
  let idle = 0;
  for (let round = 0; ; round++) {
    if (o.stopped()) return { end: "stopped", said, rounds: round };
    const control = o.control?.();
    if (control?.halt) return { end: control.halt, said, rounds: round };
    if (control?.redirect) o.history.push({ role: "user", content: `The Chair has redirected you. Your objective now: ${control.redirect}` });
    if (round === o.maxRounds) return { end: "limit", said, rounds: round };
    said = "";
    const asked = performance.now();
    let reasoned = 0;
    let step: Extract<AgentStep, { kind: "text" }> | null = null;
    const calls: ToolCall[] = [];
    const opaque: unknown[] = [];
    let outcome: { cancelled: boolean };
    try {
      outcome = await manager.infer({
        model: o.model,
        effort: o.effort,
        messages: o.history,
        tools: o.tools,
        attribution: o.attribution,
        budget: o.budget,
        coordination: o.coordination,
        cacheKey: o.cacheKey,
        onRecord: o.onRecord,
        stopped: o.stopped,
        onRequest: o.onRequest,
        onRetry: () => {
          // A transient failure: what the failed attempt streamed is replaced by the retry.
          said = "";
          if (step) o.steps.splice(o.steps.indexOf(step), 1);
          step = null;
          calls.length = 0;
          opaque.length = 0;
          o.onStream();
        },
        onEvent: (event) => {
          if (event.type === "delta") {
            said += event.text;
            if (!step) o.steps.push((step = { kind: "text", text: "" }));
            step.text = said;
            o.onStream();
          } else if (event.type === "reasoning") {
            o.mind.reasoning += event.text;
            reasoned = performance.now();
            o.onStream();
          } else if (event.type === "toolCall") {
            calls.push({ id: event.id, name: event.name, arguments: event.arguments });
          } else if (event.type === "opaque") {
            opaque.push(event.item);
          }
        },
      });
    } catch (err) {
      if (err instanceof Refused) return { end: "refused", said, rounds: round, reason: err.reason };
      if (err instanceof ProviderStopped) return { end: "provider", said, rounds: round, reason: err.reason };
      throw err;
    }
    if (reasoned) o.mind.thought += reasoned - asked;
    if (outcome.cancelled) return { end: "stopped", said, rounds: round + 1 };
    o.history.push({ role: "assistant", content: said, ...(calls.length ? { toolCalls: calls } : {}), ...(opaque.length ? { opaque } : {}) });
    if (!calls.length) return { end: "done", said, rounds: round + 1 };

    let fresh = 0;
    let spent = false;
    const runOne = async (call: ToolCall, pending: Extract<AgentStep, { kind: "tool" }>) => {
      const key = `${call.name}\u0000${call.arguments.trim()}`;
      const before = DETERMINISTIC.has(call.name) ? earlier.get(key) : undefined;
      let result: ToolOutcome;
      if (before) {
        result = { ...before, output: `(You made this exact call before; the result is the same.)\n${before.output}`, step: { ...before.step, label: `Repeated an earlier call: ${before.step.label}` }, changes: [] };
      } else if (o.budget && !o.budget.useToolCall()) {
        spent = true;
        result = { output: "The session's tool-call limit is reached. Reply now with your report.", step: { label: "No tool calls left in the session's budget", ok: false }, changes: [] };
      } else {
        result = await o.run(call);
        if (!/^Tried .*(doesn't have|that doesn't exist)/.test(result.step.label)) fresh++;
        if (DETERMINISTIC.has(call.name)) earlier.set(key, result);
      }
      Object.assign(pending, result.step, { pending: false });
      if (result.changes.length) pending.changed = [o.record(result.changes), result.changes.length];
      if (result.leanCheck) {
        const check = result.leanCheck;
        o.leanChecks.splice(0, o.leanChecks.length, ...o.leanChecks.filter((c) => c.code !== check.code), check);
      }
      return result;
    };

    // Consecutive calls that only read run together; the rest one at a time, in order.
    const results: ToolOutcome[] = new Array(calls.length);
    for (let i = 0; i < calls.length; ) {
      let j = i + 1;
      if (readOnly.has(calls[i].name)) while (j < calls.length && readOnly.has(calls[j].name)) j++;
      const batch = calls.slice(i, j).map((call) => {
        const pending: Extract<AgentStep, { kind: "tool" }> = { kind: "tool", id: call.id, name: call.name, label: "Working…", ok: true, pending: true };
        o.steps.push(pending);
        return { call, pending };
      });
      o.onStep();
      const done = await Promise.all(batch.map(({ call, pending }) => runOne(call, pending)));
      done.forEach((result, k) => (results[i + k] = result));
      o.onStep();
      i = j;
    }
    calls.forEach((call, i) => o.history.push({ role: "tool", toolCallId: call.id, name: call.name, content: results[i].output }));
    o.onStep();
    if (spent) return { end: "refused", said, rounds: round + 1, reason: { kind: "tools", detail: "The session's tool-call limit is reached." } };
    idle = fresh ? 0 : idle + 1;
    if (idle >= STALL_ROUNDS) return { end: "stalled", said, rounds: round + 1 };
  }
}
