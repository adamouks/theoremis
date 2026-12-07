import { describe, expect, it } from "vitest";
import { backoff, classifyFailure, InferenceManager, ProviderStopped, Refused, UsageRecorder, type Transport, type UsageBackend } from "./inference";
import { BudgetLedger, type BudgetLimits } from "./research/budget";
import type { StreamEvent } from "./types";
import { addRecord, formatTokens, groupUsage, mergeRows, NO_USAGE, rowOf, rowsSince, tokenSplit, totalsOf, windowName, type UsageLedger, type UsageRecord } from "./usage";

const LIMITS: BudgetLimits = { requests: 50, coordination: 10, ms: 60_000, concurrent: 4, toolCalls: 100 };
const attribution = { role: "prover", mode: "seminar" as const };
const chatgpt = { provider: "chatgpt" as const, model: "gpt-x" };
const ollama = { provider: "ollama" as const, model: "qwen3:8b" };

/** A provider whose replies the test releases one by one, recording what was sent and in what order. */
function gated() {
  const started: string[] = [];
  const pending = new Map<string, () => void>();
  let active = 0;
  let most = 0;
  const transport: Transport = {
    async stream({ messages, onEvent }) {
      const label = String(messages[0]?.content);
      started.push(label);
      active += 1;
      most = Math.max(most, active);
      await new Promise<void>((resolve) => pending.set(label, resolve));
      active -= 1;
      onEvent({ type: "delta", text: `reply to ${label}` });
      return { cancelled: false };
    },
  };
  const release = async (label: string) => {
    for (let i = 0; i < 20 && !pending.has(label); i++) await new Promise((r) => setTimeout(r, 1));
    pending.get(label)!();
    pending.delete(label);
    await new Promise((r) => setTimeout(r, 1));
  };
  return { transport, started, release, most: () => most };
}

const ask = (manager: InferenceManager, label: string, o: Partial<Parameters<InferenceManager["infer"]>[0]> = {}) =>
  manager.infer({ model: chatgpt, messages: [{ role: "user", content: label }], attribution, onEvent: () => {}, ...o });

describe("the inference manager", () => {
  it("queues each provider's requests in order, no more at once than it serves", async () => {
    const g = gated();
    const manager = new InferenceManager({ transport: g.transport, providerLimits: { chatgpt: 2, ollama: 1 } });
    const done = ["a", "b", "c", "d"].map((x) => ask(manager, x));
    await new Promise((r) => setTimeout(r, 5));
    expect(g.started).toEqual(["a", "b"]);
    expect(manager.busy("chatgpt")).toEqual({ active: 2, waiting: 2 });
    await g.release("b");
    expect(g.started).toEqual(["a", "b", "c"]);
    await g.release("a");
    await g.release("c");
    await g.release("d");
    await Promise.all(done);
    expect(g.most()).toBe(2);
    expect(manager.busy("chatgpt")).toEqual({ active: 0, waiting: 0 });

    // Ollama, one at a time.
    const o = gated();
    const local = new InferenceManager({ transport: o.transport });
    const both = ["x", "y"].map((x) => ask(local, x, { model: ollama }));
    await new Promise((r) => setTimeout(r, 5));
    expect(o.started).toEqual(["x"]);
    await o.release("x");
    await o.release("y");
    await Promise.all(both);
    expect(o.most()).toBe(1);
  });

  it("reserves the budget before sending, so agents at once can't overshoot it", async () => {
    let sent = 0;
    const transport: Transport = {
      async stream({ onEvent }) {
        sent += 1;
        await new Promise((r) => setTimeout(r, 2));
        onEvent({ type: "usage", inputTokens: 100, outputTokens: 20 });
        return { cancelled: false };
      },
    };
    const manager = new InferenceManager({ transport, providerLimits: { chatgpt: 8 } });
    const budget = new BudgetLedger({ ...LIMITS, requests: 4 });
    const results = await Promise.allSettled(Array.from({ length: 8 }, (_, i) => ask(manager, `r${i}`, { budget })));
    // One of the four is held back for the synthesis.
    expect(sent).toBe(3);
    expect(results.filter((r) => r.status === "rejected").every((r) => (r as PromiseRejectedResult).reason instanceof Refused)).toBe(true);
    expect(budget.spent()).toMatchObject({ requests: 3, tokens: 360 });
    await ask(manager, "synthesis", { budget, final: true });
    expect(sent).toBe(4);
  });

  it("refuses past a daily cap, counting what is already on its way", async () => {
    let today = 0;
    const manager = new InferenceManager({ transport: { stream: async () => ({ cancelled: false }) }, dailyUsed: () => today });
    manager.setDailyCaps({ chatgpt: 2 });
    await ask(manager, "a");
    today = 2;
    await expect(ask(manager, "b")).rejects.toMatchObject({ reason: { kind: "daily" } });
    await expect(ask(manager, "c", { model: ollama })).resolves.toMatchObject({ cancelled: false });
  });

  it("records the provider's counts when it gives them, and estimates only when it doesn't", async () => {
    const records: UsageRecord[] = [];
    const counted: Transport = {
      async stream({ onEvent }) {
        onEvent({ type: "delta", text: "x".repeat(70) });
        onEvent({ type: "usage", inputTokens: 1200, outputTokens: 30, reasoningTokens: 10, cachedTokens: 800 } as StreamEvent);
        return { cancelled: false };
      },
    };
    const uncounted: Transport = {
      async stream({ onEvent }) {
        onEvent({ type: "delta", text: "x".repeat(70) });
        return { cancelled: false };
      },
    };
    await ask(new InferenceManager({ transport: counted, onRecord: (r) => records.push(r) }), "hello", { effort: "high" });
    await ask(new InferenceManager({ transport: uncounted, onRecord: (r) => records.push(r) }), "hello", { model: ollama });
    expect(records[0]).toMatchObject({ provider: "chatgpt", effort: "high", reported: { input: 1200, output: 30, reasoning: 10, cached: 800 }, outcome: "ok", retries: 0, role: "prover", mode: "seminar" });
    expect(records[0].estimated).toBeUndefined();
    expect(records[1].reported).toBeUndefined();
    expect(records[1].estimated).toMatchObject({ output: 20 });
    expect(records[1].estimated!.input).toBeGreaterThan(0);
  });

  it("passes on the plan's windows as the provider reported them", async () => {
    const seen: unknown[] = [];
    const transport: Transport = {
      async stream({ onEvent }) {
        onEvent({ type: "limits", windows: [{ name: "primary", usedPercent: 40, windowMinutes: 300, resetsInSeconds: 60 }] } as StreamEvent);
        return { cancelled: false };
      },
    };
    await ask(new InferenceManager({ transport, now: () => 1000, onAllowance: (a) => seen.push(a) }), "x");
    expect(seen).toEqual([{ provider: "chatgpt", reportedAt: 1000, windows: [{ name: "primary", usedPercent: 40, windowMinutes: 300, resetsAt: 61_000 }] }]);
  });

  it("retries transient failures with backoff, and stops on rate limits that outlast the retries and on spent allowances", async () => {
    const waits: number[] = [];
    const failing = (messages: string[]): Transport => {
      let n = 0;
      return {
        async stream({ onEvent }) {
          const m = messages[n++];
          if (m) throw new Error(m);
          onEvent({ type: "delta", text: "ok" });
          return { cancelled: false };
        },
      };
    };
    const records: UsageRecord[] = [];
    const retried = new InferenceManager({ transport: failing(["ChatGPT returned 503.", "The reply dropped mid-reply."]), sleep: async (ms) => void waits.push(ms), onRecord: (r) => records.push(r) });
    let retries = 0;
    await ask(retried, "x", { onRetry: () => retries++ });
    expect(retries).toBe(2);
    expect(waits).toHaveLength(2);
    expect(waits[1]).toBeGreaterThan(waits[0]);
    expect(records.map((r) => r.outcome)).toEqual(["failed", "failed", "ok"]);

    const limited = new InferenceManager({ transport: failing(["returned 429: too many requests", "returned 429", "returned 429"]), sleep: async () => {} });
    await expect(ask(limited, "x")).rejects.toBeInstanceOf(ProviderStopped);
    const spent = new InferenceManager({ transport: failing(["You've hit your usage limit."]), sleep: async () => {} });
    await expect(ask(spent, "x")).rejects.toMatchObject({ reason: { kind: "allowance" } });
    const fatal = new InferenceManager({ transport: failing(["The model doesn't exist."]), sleep: async () => {} });
    await expect(ask(fatal, "x")).rejects.toThrow("The model doesn't exist.");
  });

  it("sends nothing for a request stopped while it waited its turn", async () => {
    const g = gated();
    const manager = new InferenceManager({ transport: g.transport, providerLimits: { chatgpt: 1 } });
    let stop = false;
    const first = ask(manager, "first");
    const second = ask(manager, "second", { stopped: () => stop });
    await new Promise((r) => setTimeout(r, 5));
    stop = true;
    await g.release("first");
    await first;
    expect(await second).toEqual({ cancelled: true });
    expect(g.started).toEqual(["first"]);
  });

  it("tells failures apart by what they say", () => {
    expect(classifyFailure("You've hit your usage limit for GPT-5.")).toBe("allowance");
    expect(classifyFailure("ChatGPT returned 429.")).toBe("rate-limit");
    expect(classifyFailure("ChatGPT returned 502.")).toBe("transient");
    expect(classifyFailure("The reply dropped mid-reply.")).toBe("transient");
    expect(classifyFailure("This model doesn't support tools.")).toBe("fatal");
    expect(backoff(1, "rate-limit", 0)).toBe(8000);
    expect(backoff(2, "transient", 0)).toBe(3000);
  });
});

describe("the usage record", () => {
  const record = (extra: Partial<UsageRecord>): UsageRecord => ({ ...attribution, at: new Date(2026, 10, 20, 9).getTime(), provider: "chatgpt", model: "gpt-x", latencyMs: 100, retries: 0, outcome: "ok", ...extra });

  it("adds reported counts and estimates up apart, never one for the other", () => {
    let t = addRecord(NO_USAGE, record({ reported: { input: 100, output: 10, cached: 50 } }));
    t = addRecord(t, record({ estimated: { input: 40, output: 4 } }));
    t = addRecord(t, record({ outcome: "failed", retries: 1, estimated: { input: 40, output: 0 } }));
    expect(t).toMatchObject({ requests: 3, reported: 1, inputTokens: 100, outputTokens: 10, cachedTokens: 50, estimatedInputTokens: 80, estimatedOutputTokens: 4, failed: 1, retries: 1 });
    expect(tokenSplit(t)).toEqual({ reported: 110, estimated: 84 });
  });

  it("keeps rows by day and attribution, and groups them any way", () => {
    const rows = mergeRows([
      rowOf(record({ reported: { input: 100, output: 10 } })),
      rowOf(record({ reported: { input: 200, output: 20 } })),
      rowOf(record({ role: "skeptic", effort: "low", estimated: { input: 10, output: 1 } })),
      rowOf(record({ at: new Date(2026, 10, 18, 9).getTime(), mode: "auto", role: "generalist", reported: { input: 5, output: 5 } })),
    ]);
    expect(rows).toHaveLength(3);
    expect(groupUsage(rows, "role").map((g) => [g.key, g.totals.requests])).toEqual([
      ["prover", 2],
      ["generalist", 1],
      ["skeptic", 1],
    ]);
    expect(groupUsage(rows, "effort").map((g) => g.key)).toContain("—");
    expect(totalsOf(rowsSince(rows, "2026-11-19")).requests).toBe(3);
    expect(totalsOf(rows).inputTokens).toBe(305);
  });

  it("writes in batches, keeps what it couldn't write, counts today for the caps, and can be cleared", async () => {
    let stored: UsageLedger = { since: 1, rows: [rowOf(record({ reported: { input: 1, output: 1 } }))], allowances: [] };
    let fail = false;
    const writes: number[] = [];
    const backend: UsageBackend = {
      load: async () => stored,
      record: async (rows) => {
        if (fail) throw new Error("disk full");
        writes.push(rows.length);
        stored = { ...stored, rows: mergeRows([...stored.rows, ...rows]) };
      },
      clear: async () => (stored = { since: 2, rows: [], allowances: [] }),
    };
    const now = new Date(2026, 10, 20, 12).getTime();
    const recorder = new UsageRecorder(backend, () => now, 60_000);
    await recorder.start();
    expect(recorder.todayRequests("chatgpt")).toBe(1);
    recorder.add(record({}));
    recorder.add(record({}));
    expect(recorder.todayRequests("chatgpt")).toBe(3);
    fail = true;
    await recorder.flush();
    expect(writes).toEqual([]);
    fail = false;
    const ledger = await recorder.ledger();
    expect(writes).toEqual([2]);
    expect(totalsOf(ledger.rows).requests).toBe(3);
    await recorder.clear();
    expect(recorder.todayRequests("chatgpt")).toBe(0);
    expect((await recorder.ledger()).rows).toEqual([]);
  });

  it("says token counts and windows plainly", () => {
    expect(formatTokens(950)).toBe("950");
    expect(formatTokens(12_300)).toBe("12.3k");
    expect(formatTokens(476_000)).toBe("476k");
    expect(formatTokens(2_500_000)).toBe("2.5M");
    expect(windowName({ name: "primary", windowMinutes: 300 })).toBe("5-hour window");
    expect(windowName({ name: "secondary", windowMinutes: 10080 })).toBe("weekly window");
  });
});
