// What inference uses, measured once per request by the inference manager (lib/inference.ts)
// and attributed to the provider, model, effort, agent role and instance, collaboration mode,
// project and research session it served. Counts the provider reported are kept apart from
// estimates, and no count, allowance or price is ever made up: a missing number stays missing.

import type { ChatMessage, Provider } from "./types";

/** How the collaborator worked; "benchmark" for the runs of a benchmark (lib/research/benchmark.ts). */
export type CollaborationMode = "manual" | "auto" | "seminar" | "council" | "benchmark";

/** Who a request served. */
export interface Attribution {
  /** The agent role, e.g. "generalist" or "prover". */
  role: string;
  /** The agent instance within a research session. */
  agent?: string;
  mode: CollaborationMode;
  project?: string;
  document?: string;
  /** The research session, or the reply for Manual and Auto. */
  session?: string;
}

/** Tokens as the provider counted them. A count it didn't give is absent, not zero. */
export interface ReportedTokens {
  input?: number;
  output?: number;
  reasoning?: number;
  cached?: number;
}

export interface UsageRecord extends Attribution {
  at: number;
  provider: Provider;
  model: string;
  effort?: string;
  /** The provider's own counts, when it reported them. */
  reported?: ReportedTokens;
  /** Estimated from the characters sent and received, only when the provider didn't report. */
  estimated?: { input: number; output: number };
  /** From sending the request to its last event. */
  latencyMs: number;
  /** From sending the request to the first text, reasoning or tool call. */
  firstTokenMs?: number;
  /** 1 when this attempt repeated one that failed transiently, so totals count retries. */
  retries: number;
  outcome: "ok" | "failed" | "cancelled";
  error?: string;
  /** Estimated cost in millionths of a dollar: metered APIs only (none is connected yet). */
  costMicros?: number;
}

export interface UsageTotals {
  requests: number;
  failed: number;
  cancelled: number;
  retries: number;
  /** Requests whose tokens the provider counted; their counts are in the next four. */
  reported: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  /** Estimates for the requests the provider didn't count. */
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  latencyMs: number;
  costMicros: number;
}

export const NO_USAGE: Readonly<UsageTotals> = Object.freeze({
  requests: 0,
  failed: 0,
  cancelled: 0,
  retries: 0,
  reported: 0,
  inputTokens: 0,
  outputTokens: 0,
  reasoningTokens: 0,
  cachedTokens: 0,
  estimatedInputTokens: 0,
  estimatedOutputTokens: 0,
  latencyMs: 0,
  costMicros: 0,
});

/** `totals` with one more request added. */
export function addRecord(totals: UsageTotals, r: UsageRecord): UsageTotals {
  const counted = !!r.reported && (r.reported.input !== undefined || r.reported.output !== undefined);
  return {
    requests: totals.requests + 1,
    failed: totals.failed + (r.outcome === "failed" ? 1 : 0),
    cancelled: totals.cancelled + (r.outcome === "cancelled" ? 1 : 0),
    retries: totals.retries + r.retries,
    reported: totals.reported + (counted ? 1 : 0),
    inputTokens: totals.inputTokens + (r.reported?.input ?? 0),
    outputTokens: totals.outputTokens + (r.reported?.output ?? 0),
    reasoningTokens: totals.reasoningTokens + (r.reported?.reasoning ?? 0),
    cachedTokens: totals.cachedTokens + (r.reported?.cached ?? 0),
    estimatedInputTokens: totals.estimatedInputTokens + (r.estimated?.input ?? 0),
    estimatedOutputTokens: totals.estimatedOutputTokens + (r.estimated?.output ?? 0),
    latencyMs: totals.latencyMs + r.latencyMs,
    costMicros: totals.costMicros + (r.costMicros ?? 0),
  };
}

export function sumUsage(a: UsageTotals, b: UsageTotals): UsageTotals {
  const out = { ...a };
  for (const key of Object.keys(out) as (keyof UsageTotals)[]) out[key] = a[key] + b[key];
  return out;
}

/** Tokens a record used: the provider's count where it gave one, the estimate otherwise. */
export function tokensUsed(r: Pick<UsageRecord, "reported" | "estimated">): number {
  const reported = (r.reported?.input ?? 0) + (r.reported?.output ?? 0);
  if (r.reported && (r.reported.input !== undefined || r.reported.output !== undefined)) return reported;
  return (r.estimated?.input ?? 0) + (r.estimated?.output ?? 0);
}

/** Totals' tokens, reported and estimated kept apart. */
export function tokenSplit(t: UsageTotals): { reported: number; estimated: number } {
  return { reported: t.inputTokens + t.outputTokens, estimated: t.estimatedInputTokens + t.estimatedOutputTokens };
}

// ---------------------------------------------------------------------------
// Estimates, for providers that don't count, and for reserving budget before a request.

/** About how many tokens text is. Mathematics in LaTeX runs shorter per token than prose, so this errs high. */
export function estimateTokens(text: string): number {
  return Math.ceil(text.length / 3.5);
}

/** What an image costs in tokens, roughly (a high-detail page). */
const IMAGE_TOKENS = 1100;

/** About how many tokens a request's messages are. */
export function estimateMessages(messages: ChatMessage[]): number {
  let total = 0;
  for (const m of messages) {
    total += 4 + estimateTokens(m.content);
    for (const call of m.toolCalls ?? []) total += 8 + estimateTokens(call.arguments);
    total += (m.images?.length ?? 0) * IMAGE_TOKENS;
    // Encrypted reasoning items go back verbatim; their size is a fair proxy for their tokens.
    for (const item of m.opaque ?? []) total += estimateTokens(JSON.stringify(item)) / 2;
  }
  return Math.ceil(total);
}

// ---------------------------------------------------------------------------
// Billing: whether money is involved at all. Prices are only for metered APIs, and none is
// connected: ChatGPT runs on the person's plan, Ollama on this computer.

export type Billing = "plan" | "local" | "metered";

export const BILLING: Record<Provider, Billing> = {
  chatgpt: "plan",
  ollama: "local",
};

/** Dollars per million tokens, by `provider:model`, for metered APIs. Empty: nothing here is metered. */
export const PRICES: Record<string, { input: number; output: number; cachedInput?: number }> = {};

/** The estimated cost of a request in millionths of a dollar, or undefined when nothing is billed per token. */
export function costOf(provider: Provider, model: string, tokens: { input: number; output: number; cached?: number }): number | undefined {
  if (BILLING[provider] !== "metered") return undefined;
  const price = PRICES[`${provider}:${model}`];
  if (!price) return undefined;
  const cached = tokens.cached ?? 0;
  const fresh = Math.max(0, tokens.input - cached);
  return Math.round(fresh * price.input + cached * (price.cachedInput ?? price.input) + tokens.output * price.output);
}

// ---------------------------------------------------------------------------
// The record kept on this computer (src-tauri/src/usage.rs): totals by day and attribution.

/** A row of the usage record. Mirrors `UsageRow` in usage.rs. */
export interface UsageRow {
  day: string;
  provider: string;
  model: string;
  role: string;
  effort: string;
  mode: string;
  project: string;
  requests: number;
  failed: number;
  cancelled: number;
  retries: number;
  reported: number;
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedTokens: number;
  estimatedInputTokens: number;
  estimatedOutputTokens: number;
  latencyMs: number;
  costMicros: number;
}

export interface AllowanceWindow {
  name: string;
  usedPercent: number;
  windowMinutes: number | null;
  /** Milliseconds since the epoch. */
  resetsAt: number | null;
}

/** What a provider last reported about the plan's usage windows. */
export interface Allowance {
  provider: Provider;
  reportedAt: number;
  windows: AllowanceWindow[];
}

export interface UsageLedger {
  since: number | null;
  rows: UsageRow[];
  allowances: Allowance[];
}

/** The local day of a time, `YYYY-MM-DD`. */
export function dayOf(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function rowOf(r: UsageRecord): UsageRow {
  const totals = addRecord(NO_USAGE, r);
  return {
    day: dayOf(r.at),
    provider: r.provider,
    model: r.model,
    role: r.role,
    effort: r.effort ?? "",
    mode: r.mode,
    project: r.project ?? "",
    ...totals,
  };
}

const rowKey = (r: UsageRow) => [r.day, r.provider, r.model, r.role, r.effort, r.mode, r.project].join("\u0000");

/** Rows with the same attribution added together, as the record keeps them. */
export function mergeRows(rows: UsageRow[]): UsageRow[] {
  const byKey = new Map<string, UsageRow>();
  for (const row of rows) {
    const key = rowKey(row);
    const existing = byKey.get(key);
    if (!existing) byKey.set(key, { ...row });
    else for (const field of Object.keys(NO_USAGE) as (keyof UsageTotals)[]) existing[field] += row[field];
  }
  return [...byKey.values()];
}

export type UsageDimension = "provider" | "model" | "role" | "mode" | "effort" | "project" | "day";

/** Totals of the rows grouped by one dimension, largest first by requests. */
export function groupUsage(rows: UsageRow[], by: UsageDimension): { key: string; totals: UsageTotals }[] {
  const groups = new Map<string, UsageTotals>();
  for (const row of rows) {
    const key = row[by] || "—";
    const sum = groups.get(key) ?? { ...NO_USAGE };
    for (const field of Object.keys(NO_USAGE) as (keyof UsageTotals)[]) sum[field] += row[field];
    groups.set(key, sum);
  }
  return [...groups.entries()].map(([key, totals]) => ({ key, totals })).sort((a, b) => b.totals.requests - a.totals.requests || a.key.localeCompare(b.key));
}

/** Rows from `fromDay` on (inclusive), for "today" or "the last 7 days". */
export function rowsSince(rows: UsageRow[], fromDay: string): UsageRow[] {
  return rows.filter((r) => r.day >= fromDay);
}

export function totalsOf(rows: UsageRow[]): UsageTotals {
  return groupUsage(rows, "provider").reduce((sum, g) => sumUsage(sum, g.totals), { ...NO_USAGE });
}

// ---------------------------------------------------------------------------
// Words and numbers for the interface.

export function formatTokens(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 100_000) return `${(n / 1000).toFixed(1).replace(/\.0$/, "")}k`;
  if (n < 1_000_000) return `${Math.round(n / 1000)}k`;
  return `${(n / 1_000_000).toFixed(2).replace(/\.?0+$/, "")}M`;
}

/** "5-hour window", "weekly window", or the minutes when it's another length. */
export function windowName(w: Pick<AllowanceWindow, "name" | "windowMinutes">): string {
  const m = w.windowMinutes;
  if (m === 300) return "5-hour window";
  if (m === 10080) return "weekly window";
  if (m && m % 1440 === 0) return `${m / 1440}-day window`;
  if (m && m % 60 === 0) return `${m / 60}-hour window`;
  if (m) return `${m}-minute window`;
  return `${w.name} window`;
}
