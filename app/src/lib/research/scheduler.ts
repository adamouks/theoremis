// The deterministic part of running a team: which agents may start, in what order, and when
// an agent waiting on others may go ahead. Nothing here asks a model.

import type { BudgetLedger } from "./budget";
import { FINISHED, type AgentInstance } from "./types";

/** Requests an agent needs to do anything useful: read, work, report. */
export const MIN_AGENT_REQUESTS = 3;

/**
 * The scheduler runs the team: the agents the Chair recruited. The runtime's own agents (the
 * Chair, the Council's members, the Synthesizer) are run by the runtime when it needs them; their
 * "waiting" means idle, not waiting on a dependency.
 */
export const scheduled = (a: AgentInstance) => a.recruitedBy !== "runtime";

/** Team agents that still count against the budget: not finished, not suspended. */
const pending = (a: AgentInstance) => scheduled(a) && (a.state === "queued" || a.state === "waiting" || a.state === "working");

/**
 * Moves agents between waiting and queued as their dependencies finish. A dependency that
 * failed or was retired still releases its dependents: they are told what happened rather than
 * left waiting for ever. A dependency that is suspended holds them.
 */
export function refresh(agents: AgentInstance[]): void {
  const byId = new Map(agents.map((a) => [a.id, a]));
  for (const a of agents) {
    if (!scheduled(a) || (a.state !== "waiting" && a.state !== "queued")) continue;
    const blocked = a.dependsOn.some((id) => {
      const dep = byId.get(id);
      return dep !== undefined && !FINISHED.has(dep.state);
    });
    a.state = blocked ? "waiting" : "queued";
  }
}

/** Agents ready to start, in order: by priority, then by when they were recruited. */
export function ready(agents: AgentInstance[]): AgentInstance[] {
  return agents
    .map((a, i) => ({ a, i }))
    .filter(({ a }) => scheduled(a) && a.state === "queued")
    .sort((x, y) => x.a.allocation.priority - y.a.allocation.priority || x.i - y.i)
    .map(({ a }) => a);
}

/**
 * Removes dependencies that would close a cycle (each agent waiting on another that waits on
 * it), keeping the earlier-recruited agent's. Returns what was dropped, as [agent, dependency].
 */
export function breakCycles(agents: AgentInstance[]): [string, string][] {
  const byId = new Map(agents.map((a) => [a.id, a]));
  const dropped: [string, string][] = [];
  const reaches = (from: string, to: string, seen = new Set<string>()): boolean => {
    if (from === to) return true;
    if (seen.has(from)) return false;
    seen.add(from);
    return (byId.get(from)?.dependsOn ?? []).some((next) => reaches(next, to, seen));
  };
  for (const a of agents) {
    for (const dep of [...a.dependsOn]) {
      if (!byId.has(dep) || reaches(dep, a.id)) {
        a.dependsOn = a.dependsOn.filter((d) => d !== dep);
        dropped.push([a.id, dep]);
      }
    }
  }
  return dropped;
}

/** Requests the budget can still give new agents, after what pending agents are expected to use. */
export function headroom(agents: AgentInstance[], budget: BudgetLedger): number {
  const committed = agents.filter(pending).reduce((n, a) => n + Math.min(MIN_AGENT_REQUESTS, Math.max(0, a.allocation.rounds - a.rounds)), 0);
  // One request is kept for the Chair to reassess, beyond the one the ledger holds for the synthesis.
  return budget.requestsLeft() - 1 - committed;
}

/**
 * Shares the requests left among new agents by what each would like (its role's rounds at its
 * effort): everyone gets what it asks while the budget allows, else a proportional share, never
 * less than an agent needs to do anything.
 */
export function allocate(wanted: number[], available: number): number[] {
  const total = wanted.reduce((n, w) => n + w, 0);
  if (total <= available) return wanted;
  return wanted.map((w) => Math.max(MIN_AGENT_REQUESTS, Math.floor((w * Math.max(available, 0)) / Math.max(total, 1))));
}

/** How many agents may work at once: the session's limit, and no more than the provider serves. */
export function concurrencyFor(sessionLimit: number, providerLimit: number): number {
  return Math.max(1, Math.min(sessionLimit, providerLimit));
}
