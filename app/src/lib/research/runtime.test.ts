// The deterministic runtime: the budget ledger, the scheduler and routing. None of it asks a model.

import { describe, expect, it } from "vitest";
import type { ModelInfo } from "../types";
import { NO_USAGE } from "../usage";
import { BudgetLedger, DEFAULT_RESEARCH, limitsFrom, NOTHING_SPENT, outputAllowance, type BudgetLimits, type Reservation } from "./budget";
import { route, roundsAt } from "./routing";
import { allocate, breakCycles, concurrencyFor, headroom, MIN_AGENT_REQUESTS, ready, refresh } from "./scheduler";
import type { AgentInstance, AgentState } from "./types";

const LIMITS: BudgetLimits = { requests: 10, coordination: 4, ms: 60_000, concurrent: 3, toolCalls: 5 };
const isReservation = (r: Reservation | { kind: string }): r is Reservation => "id" in r;

describe("the budget ledger", () => {
  it("reads the limits from the settings, giving the Chair at least a plan and a synthesis", () => {
    expect(limitsFrom(DEFAULT_RESEARCH)).toEqual({ requests: 80, coordination: 20, tokens: undefined, ms: 30 * 60_000, concurrent: 3, toolCalls: 400 });
    expect(limitsFrom({ ...DEFAULT_RESEARCH, requests: 4, coordinationPercent: 5, tokens: 50_000 })).toMatchObject({ requests: 4, coordination: 2, tokens: 50_000 });
    expect(limitsFrom({ ...DEFAULT_RESEARCH, requests: 1 }).coordination).toBe(1);
  });

  it("holds one request back for the synthesis, which only a final request may use", () => {
    const ledger = new BudgetLedger({ ...LIMITS, requests: 3 });
    const a = ledger.reserve({ tokens: 10 });
    const b = ledger.reserve({ tokens: 10 });
    expect(isReservation(a) && isReservation(b)).toBe(true);
    // Two in flight and one held back: the third is refused.
    expect(ledger.reserve({ tokens: 10 })).toMatchObject({ kind: "requests" });
    expect(ledger.requestsLeft()).toBe(0);
    const final = ledger.reserve({ tokens: 10, final: true });
    expect(isReservation(final)).toBe(true);
    expect(ledger.reserve({ tokens: 10, final: true })).toMatchObject({ kind: "requests" });
  });

  it("can't be overshot by requests reserved at the same time", () => {
    const ledger = new BudgetLedger({ ...LIMITS, requests: 6 });
    const claims = Array.from({ length: 20 }, () => ledger.reserve({ tokens: 1 }));
    expect(claims.filter(isReservation)).toHaveLength(5);
    for (const c of claims.filter(isReservation)) ledger.settle(c, { tokens: 100 });
    expect(ledger.spent().requests).toBe(5);
    expect(ledger.spent().tokens).toBe(500);
  });

  it("keeps the coordination share apart, and the synthesis counts against it", () => {
    const ledger = new BudgetLedger({ ...LIMITS, coordination: 3 });
    const c1 = ledger.reserve({ coordination: true, tokens: 1 });
    const c2 = ledger.reserve({ coordination: true, tokens: 1 });
    expect(isReservation(c1) && isReservation(c2)).toBe(true);
    expect(ledger.reserve({ coordination: true, tokens: 1 })).toMatchObject({ kind: "coordination" });
    // Specialists' requests aren't coordination.
    expect(isReservation(ledger.reserve({ tokens: 1 }))).toBe(true);
    expect(isReservation(ledger.reserve({ tokens: 1, final: true }))).toBe(true);
    expect(ledger.coordinationLeft()).toBe(0);
  });

  it("reserves tokens on an estimate and settles them with what was used", () => {
    const ledger = new BudgetLedger({ ...LIMITS, tokens: 10_000 });
    const a = ledger.reserve({ tokens: 6000 });
    expect(isReservation(a)).toBe(true);
    expect(ledger.reserve({ tokens: 6000 })).toMatchObject({ kind: "tokens" });
    if (isReservation(a)) ledger.settle(a, { tokens: 1500 });
    expect(isReservation(ledger.reserve({ tokens: 6000 }))).toBe(true);
    expect(outputAllowance("xhigh")).toBeGreaterThan(outputAllowance("high"));
    expect(outputAllowance("high")).toBeGreaterThan(outputAllowance(undefined));
  });

  it("gives back a reservation for a request that was never sent", () => {
    const ledger = new BudgetLedger({ ...LIMITS, requests: 2 });
    const a = ledger.reserve({ tokens: 1 });
    expect(ledger.reserve({ tokens: 1 })).toMatchObject({ kind: "requests" });
    if (isReservation(a)) ledger.release(a);
    expect(ledger.spent().requests).toBe(0);
    expect(isReservation(ledger.reserve({ tokens: 1 }))).toBe(true);
  });

  it("counts tool calls exactly, and stops at the limit", () => {
    const ledger = new BudgetLedger(LIMITS);
    expect(Array.from({ length: 7 }, () => ledger.useToolCall())).toEqual([true, true, true, true, true, false, false]);
    expect(ledger.spent().toolCalls).toBe(5);
  });

  it("stops at the time limit, and adds this run to what earlier runs spent", () => {
    let t = 1000;
    const before = { ...NOTHING_SPENT, requests: 7, tokens: 900, ms: 5000 };
    const ledger = new BudgetLedger(LIMITS, before, () => t);
    expect(ledger.exhausted()).toBeNull();
    const a = ledger.reserve({ tokens: 1 });
    if (isReservation(a)) ledger.settle(a, { tokens: 100 });
    t += 61_000;
    expect(ledger.exhausted()).toMatchObject({ kind: "time" });
    expect(ledger.reserve({ tokens: 1 })).toMatchObject({ kind: "time" });
    expect(ledger.spent()).toMatchObject({ requests: 8, tokens: 1000, ms: 66_000 });
    expect(ledger.thisRun()).toMatchObject({ requests: 1, tokens: 100, ms: 61_000 });
  });
});

const agent = (id: string, state: AgentState, extra: Partial<AgentInstance> = {}): AgentInstance => ({
  id,
  role: "prover",
  name: id,
  objective: "",
  blocks: [],
  dependsOn: [],
  model: { provider: "chatgpt", model: "m" },
  routing: "",
  tools: [],
  state,
  allocation: { rounds: 6, priority: 0 },
  rounds: 0,
  steps: [],
  changed: 0,
  recruitedBy: "chair",
  recruitedAt: 0,
  runs: 0,
  failures: 0,
  usage: { ...NO_USAGE },
  ...extra,
});

describe("the scheduler", () => {
  it("holds an agent until what it depends on has finished, however it finished", () => {
    const a = agent("a", "working");
    const b = agent("b", "queued", { dependsOn: ["a"] });
    const c = agent("c", "queued", { dependsOn: ["b"] });
    refresh([a, b, c]);
    expect([b.state, c.state]).toEqual(["waiting", "waiting"]);
    a.state = "failed";
    refresh([a, b, c]);
    expect([b.state, c.state]).toEqual(["queued", "waiting"]);
    b.state = "retired";
    refresh([a, b, c]);
    expect(c.state).toBe("queued");
    // A suspended dependency holds its dependents.
    const d = agent("d", "suspended");
    const e = agent("e", "queued", { dependsOn: ["d"] });
    refresh([d, e]);
    expect(e.state).toBe("waiting");
  });

  it("schedules only the team: the Chair, the Council and the Synthesizer idle without being queued", () => {
    const chair = agent("chair", "waiting", { role: "chair", recruitedBy: "runtime" });
    const member = agent("chief", "waiting", { role: "chief-skeptic", recruitedBy: "runtime" });
    const prover = agent("p", "waiting");
    refresh([chair, member, prover]);
    expect([chair.state, member.state, prover.state]).toEqual(["waiting", "waiting", "queued"]);
    expect(ready([chair, member, prover]).map((a) => a.id)).toEqual(["p"]);
    // Nor do they count against the room left for new agents.
    const ledger = new BudgetLedger({ ...LIMITS, requests: 10 });
    expect(headroom([chair, member], ledger)).toBe(headroom([], ledger));
  });

  it("starts the ready by priority, then in the order they were recruited", () => {
    const list = [agent("x", "queued", { allocation: { rounds: 4, priority: 2 } }), agent("y", "queued", { allocation: { rounds: 4, priority: 1 } }), agent("z", "waiting"), agent("w", "queued", { allocation: { rounds: 4, priority: 1 } })];
    expect(ready(list).map((a) => a.id)).toEqual(["y", "w", "x"]);
  });

  it("breaks a cycle of dependencies, keeping the earlier agent's, and drops ones to nobody", () => {
    const a = agent("a", "queued", { dependsOn: ["b"] });
    const b = agent("b", "queued", { dependsOn: ["a", "ghost"] });
    const dropped = breakCycles([a, b]);
    expect(dropped).toEqual([
      ["a", "b"],
      ["b", "ghost"],
    ]);
    expect(a.dependsOn).toEqual([]);
    expect(b.dependsOn).toEqual(["a"]);
  });

  it("counts what pending agents still need before admitting more", () => {
    const ledger = new BudgetLedger({ ...LIMITS, requests: 20 });
    // 20 − 1 held back − 1 for the Chair, less what two pending agents need.
    const team = [agent("a", "working", { rounds: 1 }), agent("b", "queued"), agent("c", "completed")];
    expect(headroom(team, ledger)).toBe(18 - MIN_AGENT_REQUESTS - MIN_AGENT_REQUESTS);
  });

  it("shares the requests among new agents in proportion, never below what an agent needs", () => {
    expect(allocate([6, 4], 20)).toEqual([6, 4]);
    expect(allocate([10, 10], 10)).toEqual([5, 5]);
    expect(allocate([10, 2], 6)).toEqual([5, MIN_AGENT_REQUESTS]);
  });

  it("runs no more agents at once than the provider serves", () => {
    expect(concurrencyFor(3, 1)).toBe(1);
    expect(concurrencyFor(8, 4)).toBe(4);
    expect(concurrencyFor(2, 4)).toBe(2);
    expect(concurrencyFor(0, 4)).toBe(1);
  });
});

const efforts = ["minimal", "low", "medium", "high"].map((id) => ({ id, description: null }));
const models: ModelInfo[] = [
  { provider: "chatgpt", id: "gpt-x", name: "GPT X", detail: null, vision: true, tools: true, efforts, defaultEffort: "medium" },
  { provider: "chatgpt", id: "gpt-x-mini", name: "GPT X mini", detail: null, vision: true, tools: true, efforts, defaultEffort: "medium" },
  { provider: "ollama", id: "qwen3:8b", name: null, detail: null, vision: false, tools: true, efforts: [], defaultEffort: null },
];
const base = { provider: "chatgpt" as const, model: "gpt-x" };

describe("routing", () => {
  it("never gives an agent more effort than the person chose", () => {
    for (const role of ["prover", "formalizer", "skeptic", "editor", "chair"] as const) {
      const r = route({ role, base, baseEffort: "medium", models, settings: { routeLightTasks: true } });
      expect(["minimal", "low", "medium"]).toContain(r.effort);
    }
    expect(route({ role: "prover", base, baseEffort: "high", models, settings: { routeLightTasks: false } }).effort).toBe("high");
  });

  it("gives deep work the person's effort, standard work a step less, and light work the least that still reasons", () => {
    const at = (role: "prover" | "skeptic" | "literature-researcher") => route({ role, base, baseEffort: "high", models, settings: { routeLightTasks: false } });
    expect(at("prover")).toMatchObject({ model: base, effort: "high" });
    expect(at("skeptic")).toMatchObject({ model: base, effort: "medium" });
    expect(at("literature-researcher")).toMatchObject({ model: base, effort: "low" });
    // The Chair can judge an objective harder than the role's usual.
    expect(route({ role: "skeptic", base, baseEffort: "high", models, settings: { routeLightTasks: false }, difficulty: "deep" }).effort).toBe("high");
  });

  it("sends light work to a smaller model of the same provider only when allowed, and never to another provider", () => {
    const on = route({ role: "citation-auditor", base, baseEffort: "high", models, settings: { routeLightTasks: true } });
    expect(on.model).toEqual({ provider: "chatgpt", model: "gpt-x-mini" });
    expect(route({ role: "citation-auditor", base, baseEffort: "high", models, settings: { routeLightTasks: false } }).model).toEqual(base);
    expect(route({ role: "prover", base, baseEffort: "high", models, settings: { routeLightTasks: true } }).model).toEqual(base);
    for (const role of ["citation-auditor", "editor", "prover"] as const) {
      expect(route({ role, base: { provider: "ollama", model: "qwen3:8b" }, models, settings: { routeLightTasks: true } }).model.provider).toBe("ollama");
    }
  });

  it("steps back up after a failure, and down as the budget runs low, except for deep work", () => {
    const failing = route({ role: "proof-repairer", base, baseEffort: "high", models, settings: { routeLightTasks: false }, difficulty: "standard", failures: 1 });
    expect(failing.effort).toBe("high");
    const late = route({ role: "skeptic", base, baseEffort: "high", models, settings: { routeLightTasks: false }, budgetUsed: 0.8 });
    expect(late.effort).toBe("low");
    expect(route({ role: "prover", base, baseEffort: "high", models, settings: { routeLightTasks: false }, budgetUsed: 0.95 }).effort).toBe("high");
  });

  it("scales an agent's rounds with its effort", () => {
    expect(roundsAt("prover", "high")).toBeGreaterThan(roundsAt("prover", "medium"));
    expect(roundsAt("prover", "low")).toBeLessThan(roundsAt("prover", "medium"));
    expect(roundsAt("chair", "low")).toBe(2);
  });
});
