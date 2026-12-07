// What a research session may spend, and the ledger that holds it to that. Every request
// reserves its share before it is sent, so agents working at once can't together overshoot
// a limit: requests, coordination requests and tool calls are exact; tokens are reserved on a
// conservative estimate and settled with what the provider reports, so the only overshoot
// possible is a reply longer than its reservation while it was already in flight.

import type { Provider } from "../types";

/** The limits a session runs under, from the research settings. */
export interface BudgetLimits {
  /** Inference requests, coordination included. */
  requests: number;
  /** The Chair's and the Council's share of `requests`. */
  coordination: number;
  /** Tokens, reported or estimated; undefined for no limit. */
  tokens?: number;
  /** Millionths of a dollar, for metered APIs only; undefined for no limit. */
  costMicros?: number;
  /** How long the session may run. */
  ms: number;
  /** Agents working at once. */
  concurrent: number;
  toolCalls: number;
}

/** What a session has spent, across every run of it (it can be resumed). */
export interface BudgetSpent {
  requests: number;
  coordination: number;
  tokens: number;
  costMicros: number;
  toolCalls: number;
  /** Time spent running, across runs. */
  ms: number;
}

export const NOTHING_SPENT: Readonly<BudgetSpent> = Object.freeze({ requests: 0, coordination: 0, tokens: 0, costMicros: 0, toolCalls: 0, ms: 0 });

/** Why a session stopped, or why something was refused. */
export interface StopReason {
  kind:
    | "completed"
    | "user"
    | "requests"
    | "coordination"
    | "tokens"
    | "cost"
    | "time"
    | "tools"
    | "daily"
    | "allowance"
    | "rate-limit"
    | "provider"
    | "no-progress"
    | "restart"
    | "error";
  detail: string;
}

/** The research settings as the backend keeps them (settings.rs `ResearchSettings`). */
export interface ResearchSettings {
  requests: number;
  /** 0: no limit. */
  tokens: number;
  minutes: number;
  concurrent: number;
  toolCalls: number;
  coordinationPercent: number;
  /** Requests a day per provider; absent or 0: no limit. */
  dailyRequests: Partial<Record<Provider, number>>;
  councilEscalation: boolean;
  routeLightTasks: boolean;
}

export const DEFAULT_RESEARCH: Readonly<ResearchSettings> = Object.freeze({
  requests: 80,
  tokens: 0,
  minutes: 30,
  concurrent: 3,
  toolCalls: 400,
  coordinationPercent: 25,
  dailyRequests: {},
  councilEscalation: true,
  routeLightTasks: true,
});

/** The limits for one run of a session under `settings`. */
export function limitsFrom(settings: ResearchSettings): BudgetLimits {
  const requests = Math.max(1, Math.floor(settings.requests));
  return {
    requests,
    // The Chair needs at least its plan and a synthesis; beyond that, its share.
    coordination: Math.min(requests, Math.max(2, Math.round((requests * settings.coordinationPercent) / 100))),
    tokens: settings.tokens > 0 ? settings.tokens : undefined,
    ms: Math.max(1, settings.minutes) * 60_000,
    concurrent: Math.max(1, Math.floor(settings.concurrent)),
    toolCalls: Math.max(1, Math.floor(settings.toolCalls)),
  };
}

/** A request's claim on the budget while it is in flight. */
export interface Reservation {
  readonly id: number;
  readonly coordination: boolean;
  readonly tokens: number;
}

/** How much output a request may produce, roughly, by effort: what token reservations assume. */
export function outputAllowance(effort: string | undefined): number {
  switch (effort) {
    case "xhigh":
      return 32_000;
    case "high":
      return 16_000;
    case "medium":
    case "think":
      return 8_000;
    case "low":
      return 4_000;
    default:
      return 2_500;
  }
}

export class BudgetLedger {
  private next = 1;
  private readonly live = new Map<number, Reservation>();
  /** This run's spending, settled requests only. */
  private readonly run: BudgetSpent = { ...NOTHING_SPENT };
  private readonly startedAt: number;

  constructor(
    readonly limits: BudgetLimits,
    /** What earlier runs of the session spent; shown, but the limits are this run's. */
    private readonly before: BudgetSpent = NOTHING_SPENT,
    private readonly now: () => number = Date.now,
  ) {
    this.startedAt = now();
  }

  /** Requests reserved but not yet settled. */
  get inFlight(): number {
    return this.live.size;
  }

  private reserved(field: "requests" | "coordination" | "tokens"): number {
    let n = 0;
    for (const r of this.live.values()) n += field === "requests" ? 1 : field === "coordination" ? (r.coordination ? 1 : 0) : r.tokens;
    return n;
  }

  /** Time this run may still use, in milliseconds. */
  timeLeft(): number {
    return this.limits.ms - (this.now() - this.startedAt);
  }

  /**
   * Whether the session can go on at all: time and requests left. Tool calls and tokens are
   * checked where they are spent.
   */
  exhausted(): StopReason | null {
    if (this.timeLeft() <= 0) return { kind: "time", detail: `The session's time limit (${Math.round(this.limits.ms / 60_000)} min) is reached.` };
    if (this.run.requests + this.reserved("requests") >= this.limits.requests) {
      return { kind: "requests", detail: `The session's request limit (${this.limits.requests}) is reached.` };
    }
    return null;
  }

  /**
   * Reserves one request, estimated at `tokens` (prompt plus the output it may produce).
   * Returns the reservation, or why it can't be made; nothing is reserved then. One request,
   * and one of the coordination share, are held back for the session's final synthesis, so
   * its findings are always written up when the request limit is what ran out.
   */
  reserve(o: { coordination?: boolean; final?: boolean; tokens: number }): Reservation | StopReason {
    const done = this.exhausted();
    if (done) return done;
    const held = o.final ? 0 : 1;
    if (this.run.requests + this.reserved("requests") + 1 + held > this.limits.requests) {
      return { kind: "requests", detail: `The session's request limit (${this.limits.requests}) is reached.` };
    }
    if ((o.coordination || o.final) && this.run.coordination + this.reserved("coordination") + 1 + held > this.limits.coordination) {
      return { kind: "coordination", detail: `The Chair's and the Council's share of requests (${this.limits.coordination}) is spent.` };
    }
    if (this.limits.tokens !== undefined && this.run.tokens + this.reserved("tokens") + o.tokens > this.limits.tokens) {
      return { kind: "tokens", detail: `The next request could pass the session's token limit (${this.limits.tokens.toLocaleString("en")}).` };
    }
    const reservation: Reservation = { id: this.next++, coordination: !!(o.coordination || o.final), tokens: o.tokens };
    this.live.set(reservation.id, reservation);
    return reservation;
  }

  /** Settles a reservation with what the request used. A request that was sent counts, whatever its outcome. */
  settle(reservation: Reservation, used: { tokens: number; costMicros?: number }) {
    if (!this.live.delete(reservation.id)) return;
    this.run.requests += 1;
    if (reservation.coordination) this.run.coordination += 1;
    this.run.tokens += used.tokens;
    this.run.costMicros += used.costMicros ?? 0;
  }

  /** Gives a reservation back unused: the request was never sent. */
  release(reservation: Reservation) {
    this.live.delete(reservation.id);
  }

  /** Counts a tool call; false once the session's tool calls are spent. */
  useToolCall(): boolean {
    if (this.run.toolCalls >= this.limits.toolCalls) return false;
    this.run.toolCalls += 1;
    return true;
  }

  /** The share of this run's requests used or reserved, 0–1. */
  fractionUsed(): number {
    return (this.run.requests + this.reserved("requests")) / this.limits.requests;
  }

  /** Requests left in this run, apart from the one held back for the synthesis. */
  requestsLeft(): number {
    return Math.max(0, this.limits.requests - this.run.requests - this.reserved("requests") - 1);
  }

  /** Coordination requests left, apart from the one held back for the synthesis. */
  coordinationLeft(): number {
    return Math.max(0, Math.min(this.limits.coordination - this.run.coordination - this.reserved("coordination") - 1, this.requestsLeft()));
  }

  /** Everything spent, earlier runs included. */
  spent(): BudgetSpent {
    return {
      requests: this.before.requests + this.run.requests,
      coordination: this.before.coordination + this.run.coordination,
      tokens: this.before.tokens + this.run.tokens,
      costMicros: this.before.costMicros + this.run.costMicros,
      toolCalls: this.before.toolCalls + this.run.toolCalls,
      ms: this.before.ms + Math.max(0, this.now() - this.startedAt),
    };
  }

  /** This run's spending alone. */
  thisRun(): Readonly<BudgetSpent> {
    return { ...this.run, ms: Math.max(0, this.now() - this.startedAt) };
  }
}
