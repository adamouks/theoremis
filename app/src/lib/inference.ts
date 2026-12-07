// Every inference request in Theoremis goes through here: the Generalist's in Manual and Auto,
// and the Chair's, the specialists' and the Council's in a research session. One place
// queues requests for each provider's concurrency, reserves the session's budget before a
// request is sent, enforces the daily caps, retries transient failures with backoff, and
// measures what each request used, by the provider's count when it gives one.

import { api, errorMessage } from "./api";
import { BudgetLedger, outputAllowance, type Reservation, type StopReason } from "./research/budget";
import { newId } from "./text";
import { PROVIDER_LABELS, type ChatMessage, type ModelRef, type Provider, type StreamEvent, type ToolSpec } from "./types";
import { costOf, dayOf, estimateMessages, estimateTokens, rowOf, tokensUsed, type Allowance, type Attribution, type ReportedTokens, type UsageLedger, type UsageRecord } from "./usage";

/** The reply itself, as callers see it. Usage and plan windows are the manager's to read. */
export type ReplyEvent = Extract<StreamEvent, { type: "delta" | "reasoning" | "toolCall" | "opaque" }>;

export interface InferenceRequest {
  model: ModelRef;
  effort?: string;
  messages: ChatMessage[];
  tools?: ToolSpec[];
  attribution: Attribution;
  /** The research session's budget, when the request belongs to one. */
  budget?: BudgetLedger;
  /** The Chair's and the Council's requests also count against the coordination share. */
  coordination?: boolean;
  /** Requests that share a long prefix share a prompt cache, where the provider offers one. */
  cacheKey?: string;
  onEvent: (event: ReplyEvent) => void;
  /** A transient failure is about to be retried: forget what the failed attempt streamed. */
  onRetry?: () => void;
  /** Each attempt as it starts and ends, so Stop can cancel it. */
  onRequest?: (requestId: string, active: boolean) => void;
  /** Stop was asked for: no new attempt starts. */
  stopped?: () => boolean;
  /** Each attempt's usage as it is measured, for the session it belongs to. */
  onRecord?: (record: UsageRecord) => void;
  /** The research session's final synthesis, which may use what is held back for it. */
  final?: boolean;
}

export interface InferenceResult {
  cancelled: boolean;
  /** What the request used; absent when nothing was sent (stopped while it waited its turn). */
  record?: UsageRecord;
}

/** A request refused before it was sent, by a budget or a daily cap. Nothing was spent. */
export class Refused extends Error {
  constructor(readonly reason: StopReason) {
    super(reason.detail);
    this.name = "Refused";
  }
}

/** The provider stopped serving for now: an exhausted plan allowance, or rate limiting that outlasted the retries. */
export class ProviderStopped extends Error {
  constructor(readonly reason: StopReason) {
    super(reason.detail);
    this.name = "ProviderStopped";
  }
}

export type FailureKind = "transient" | "rate-limit" | "allowance" | "fatal";

/** What a failure's message (from src-tauri) says about trying again. */
export function classifyFailure(message: string): FailureKind {
  if (/usage limit/i.test(message)) return "allowance";
  if (/too many requests|rate limit|returned 429/i.test(message)) return "rate-limit";
  if (
    /dropped mid-reply|ended before|took too long|couldn't reach chatgpt|malformed reply|didn't return a reply stream|temporarily unavailable|try again shortly|stopped before finishing this reply\. try again|closed the connection before finishing|returned 5\d\d/i.test(
      message,
    )
  ) {
    return "transient";
  }
  return "fatal";
}

/** How a request reaches a provider. The app's goes through Tauri; tests and benchmarks bring their own. */
export interface Transport {
  stream(request: {
    requestId: string;
    provider: Provider;
    model: string;
    messages: ChatMessage[];
    tools?: ToolSpec[];
    effort?: string;
    cacheKey?: string;
    onEvent: (event: StreamEvent) => void;
  }): Promise<{ cancelled: boolean }>;
}

export const tauriTransport: Transport = { stream: (request) => api.streamChat(request) };

export interface ManagerOptions {
  transport?: Transport;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** Requests at once per provider. Ollama answers one at a time on this computer. */
  providerLimits?: Partial<Record<Provider, number>>;
  /** Attempts after the first, for transient failures. */
  retries?: number;
  onRecord?: (record: UsageRecord) => void;
  onAllowance?: (allowance: Allowance) => void;
  /** Requests already made today with a provider. */
  dailyUsed?: (provider: Provider) => number;
}

const DEFAULT_PROVIDER_LIMITS: Record<Provider, number> = { ollama: 1, chatgpt: 4 };

/** The pause before retry `n` (1-based): longer for rate limits. */
export function backoff(n: number, kind: FailureKind, jitter = Math.random()): number {
  const base = kind === "rate-limit" ? 8000 : 1500;
  return Math.round(base * 2 ** (n - 1) * (1 + 0.3 * jitter));
}

interface Slots {
  active: number;
  waiting: (() => void)[];
}

export class InferenceManager {
  private readonly transport: Transport;
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly retries: number;
  private readonly limits: Record<Provider, number>;
  private readonly slots = new Map<Provider, Slots>();
  private readonly sending = new Map<Provider, number>();
  private caps: Partial<Record<Provider, number>> = {};

  constructor(private readonly options: ManagerOptions = {}) {
    this.transport = options.transport ?? tauriTransport;
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    this.retries = options.retries ?? 2;
    this.limits = { ...DEFAULT_PROVIDER_LIMITS, ...options.providerLimits };
  }

  /** The person's daily request caps per provider (Settings → Research); 0 or absent: none. */
  setDailyCaps(caps: Partial<Record<Provider, number>>) {
    this.caps = { ...caps };
  }

  providerLimit(provider: Provider): number {
    return this.limits[provider];
  }

  /** Requests to `provider` being sent or waiting their turn right now. */
  busy(provider: Provider): { active: number; waiting: number } {
    const slots = this.slots.get(provider);
    return { active: slots?.active ?? 0, waiting: slots?.waiting.length ?? 0 };
  }

  private async acquire(provider: Provider): Promise<() => void> {
    let slots = this.slots.get(provider);
    if (!slots) this.slots.set(provider, (slots = { active: 0, waiting: [] }));
    const s = slots;
    if (s.active >= this.limits[provider]) await new Promise<void>((resolve) => s.waiting.push(resolve));
    else s.active += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      // The slot passes straight to the next in line, so nobody can slip in between.
      const next = s.waiting.shift();
      if (next) next();
      else s.active -= 1;
    };
  }

  private checkDaily(provider: Provider) {
    const cap = this.caps[provider];
    if (!cap) return;
    const used = (this.options.dailyUsed?.(provider) ?? 0) + (this.sending.get(provider) ?? 0);
    if (used >= cap) {
      throw new Refused({
        kind: "daily",
        detail: `Today's limit of ${cap} ${PROVIDER_LABELS[provider]} requests for Theoremis is reached. Change it in Settings, under Research.`,
      });
    }
  }

  /**
   * Sends a request and streams its reply to `onEvent`. Throws `Refused` if a budget or cap
   * refuses it before sending, `ProviderStopped` when the provider stops serving for now, and
   * the provider's error for any other failure, once the retries are spent.
   */
  async infer(req: InferenceRequest): Promise<InferenceResult> {
    const { provider, model } = req.model;
    const release = await this.acquire(provider);
    try {
      for (let attempt = 0; ; attempt++) {
        if (req.stopped?.()) return { cancelled: true };
        this.checkDaily(provider);
        const input = estimateMessages(req.messages) + (req.tools?.length ? estimateTokens(JSON.stringify(req.tools)) : 0);
        let reservation: Reservation | undefined;
        if (req.budget) {
          const claim = req.budget.reserve({ coordination: req.coordination, final: req.final, tokens: input + outputAllowance(req.effort) });
          if ("kind" in claim) throw new Refused(claim);
          reservation = claim;
        }
        const requestId = newId();
        const sent = this.now();
        let first: number | undefined;
        let reported: ReportedTokens | undefined;
        let streamed = 0;
        const measure = (outcome: UsageRecord["outcome"], error?: string): UsageRecord => {
          const counted = !!reported && (reported.input !== undefined || reported.output !== undefined);
          const record: UsageRecord = {
            ...req.attribution,
            at: sent,
            provider,
            model,
            ...(req.effort ? { effort: req.effort } : {}),
            ...(counted ? { reported } : { estimated: { input, output: Math.ceil(streamed / 3.5) } }),
            latencyMs: Math.max(0, this.now() - sent),
            ...(first !== undefined ? { firstTokenMs: Math.max(0, first - sent) } : {}),
            retries: attempt > 0 ? 1 : 0,
            outcome,
            ...(error ? { error } : {}),
          };
          const cost = costOf(provider, model, { input: reported?.input ?? input, output: reported?.output ?? Math.ceil(streamed / 3.5), cached: reported?.cached });
          if (cost !== undefined) record.costMicros = cost;
          if (reservation) req.budget?.settle(reservation, { tokens: tokensUsed(record), costMicros: record.costMicros });
          this.options.onRecord?.(record);
          req.onRecord?.(record);
          return record;
        };
        this.sending.set(provider, (this.sending.get(provider) ?? 0) + 1);
        req.onRequest?.(requestId, true);
        try {
          const outcome = await this.transport.stream({
            requestId,
            provider,
            model,
            messages: req.messages,
            ...(req.tools?.length ? { tools: req.tools } : {}),
            ...(req.effort ? { effort: req.effort } : {}),
            ...(req.cacheKey ? { cacheKey: req.cacheKey } : {}),
            onEvent: (event) => {
              if (event.type === "usage") {
                reported = { input: event.inputTokens, output: event.outputTokens, reasoning: event.reasoningTokens, cached: event.cachedTokens };
              } else if (event.type === "limits") {
                const at = this.now();
                this.options.onAllowance?.({
                  provider,
                  reportedAt: at,
                  windows: event.windows.map((w) => ({
                    name: w.name,
                    usedPercent: w.usedPercent,
                    windowMinutes: w.windowMinutes,
                    resetsAt: w.resetsInSeconds === null ? null : at + w.resetsInSeconds * 1000,
                  })),
                });
              } else {
                first ??= this.now();
                streamed += event.type === "toolCall" ? event.arguments.length + event.name.length : event.type === "opaque" ? 0 : event.text.length;
                req.onEvent(event);
              }
            },
          });
          return { cancelled: outcome.cancelled, record: measure(outcome.cancelled ? "cancelled" : "ok") };
        } catch (err) {
          const message = errorMessage(err);
          measure("failed", message);
          const kind = classifyFailure(message);
          if (kind === "allowance") throw new ProviderStopped({ kind: "allowance", detail: message });
          const retryable = kind === "transient" || kind === "rate-limit";
          if (!retryable || attempt >= this.retries || req.stopped?.()) {
            if (kind === "rate-limit") throw new ProviderStopped({ kind: "rate-limit", detail: message });
            throw err;
          }
          req.onRetry?.();
          await this.sleep(backoff(attempt + 1, kind));
        } finally {
          this.sending.set(provider, (this.sending.get(provider) ?? 1) - 1);
          req.onRequest?.(requestId, false);
        }
      }
    } finally {
      release();
    }
  }
}

// ---------------------------------------------------------------------------
// The record on this computer: requests are written in batches, and today's counts per provider
// are kept for the daily caps.

export interface UsageBackend {
  load(): Promise<UsageLedger>;
  record(rows: ReturnType<typeof rowOf>[], allowance: Allowance | null): Promise<void>;
  clear(): Promise<UsageLedger>;
}

const tauriUsage: UsageBackend = {
  load: () => api.loadUsage(),
  record: (rows, allowance) => api.recordUsage(rows, allowance),
  clear: () => api.clearUsage(),
};

export class UsageRecorder {
  private pending: UsageRecord[] = [];
  private allowance: Allowance | null = null;
  private today = { day: "", counts: new Map<Provider, number>() };
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ready = false;
  private readonly listeners = new Set<() => void>();
  private latest = new Map<Provider, Allowance>();

  constructor(
    private readonly backend: UsageBackend = tauriUsage,
    private readonly now: () => number = Date.now,
    private readonly delay = 2000,
  ) {}

  /** Reads today's counts from the record and starts writing to it. Until then, records are only counted. */
  async start() {
    try {
      const ledger = await this.backend.load();
      const day = dayOf(this.now());
      if (this.today.day !== day) this.today = { day, counts: new Map() };
      for (const row of ledger.rows) {
        if (row.day !== day) continue;
        const provider = row.provider as Provider;
        this.today.counts.set(provider, (this.today.counts.get(provider) ?? 0) + row.requests);
      }
      for (const a of ledger.allowances) if (!this.latest.has(a.provider)) this.latest.set(a.provider, a);
    } catch {
      // Without the record, the caps count from now.
    }
    this.ready = true;
    if (this.pending.length || this.allowance) this.schedule();
    this.notify();
  }

  add(record: UsageRecord) {
    const day = dayOf(record.at);
    if (this.today.day !== day) this.today = { day, counts: new Map() };
    this.today.counts.set(record.provider, (this.today.counts.get(record.provider) ?? 0) + 1);
    this.pending.push(record);
    this.schedule();
    this.notify();
  }

  setAllowance(allowance: Allowance) {
    this.allowance = allowance;
    this.latest.set(allowance.provider, allowance);
    this.schedule();
    this.notify();
  }

  /** Requests made today with `provider`, recorded or not yet written. */
  todayRequests(provider: Provider): number {
    return this.today.day === dayOf(this.now()) ? (this.today.counts.get(provider) ?? 0) : 0;
  }

  /** The plan windows each provider last reported. */
  allowances(): Allowance[] {
    return [...this.latest.values()];
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private notify() {
    for (const listener of this.listeners) listener();
  }

  private schedule() {
    if (!this.ready || this.timer !== undefined) return;
    this.timer = setTimeout(() => void this.flush(), this.delay);
  }

  /** The whole record, with what is pending written first. */
  async ledger(): Promise<UsageLedger> {
    await this.flush();
    return this.backend.load();
  }

  /**
   * Empties the record. Today's counts for the daily caps start again from nothing, as the
   * record they were read from is gone; the plan windows return with the next reply.
   */
  async clear(): Promise<UsageLedger> {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    this.pending = [];
    this.allowance = null;
    this.today = { day: dayOf(this.now()), counts: new Map() };
    this.latest.clear();
    const ledger = await this.backend.clear();
    this.notify();
    return ledger;
  }

  /** Writes what is pending now. */
  async flush() {
    if (this.timer !== undefined) clearTimeout(this.timer);
    this.timer = undefined;
    if (!this.ready || (!this.pending.length && !this.allowance)) return;
    const records = this.pending;
    const allowance = this.allowance;
    this.pending = [];
    this.allowance = null;
    try {
      await this.backend.record(records.map(rowOf), allowance);
    } catch (err) {
      // Kept for the next attempt rather than lost.
      this.pending = [...records, ...this.pending];
      this.allowance ??= allowance;
      console.error("Couldn't write the usage record", err);
    }
  }
}

/** The app's record of usage. */
export const usageRecorder = new UsageRecorder();

/** The app's inference manager. */
export const inference = new InferenceManager({
  onRecord: (record) => usageRecorder.add(record),
  onAllowance: (allowance) => usageRecorder.setAllowance(allowance),
  dailyUsed: (provider) => usageRecorder.todayRequests(provider),
});
