// A research session's record, created and read back: light enough to load with the interface,
// while the runtime that runs a session (orchestrator.ts) loads when a session first runs.

import { newId } from "../text";
import type { ModelRef } from "../types";
import { NO_USAGE } from "../usage";
import { NOTHING_SPENT, type BudgetLimits } from "./budget";
import type { ResearchSession } from "./types";

/** A new session, before the Chair has assessed anything. */
export function newSession(o: { mode: "seminar" | "council"; model: ModelRef; effort?: string; limits: BudgetLimits; leanReady: boolean; now?: number }): ResearchSession {
  const now = o.now ?? Date.now();
  return {
    id: newId(),
    mode: o.mode,
    stage: "assessing",
    model: o.model,
    ...(o.effort ? { effort: o.effort } : {}),
    agents: [],
    findings: [],
    evidence: [],
    help: [],
    council: [],
    events: [],
    direction: [],
    limits: o.limits,
    spent: { ...NOTHING_SPENT },
    usage: { ...NO_USAGE },
    calls: [],
    changes: [],
    runs: 1,
    leanReady: o.leanReady,
    startedAt: now,
    checkpointAt: now,
  };
}

/** Marks a session the app was closed under as suspended, so it can be continued. */
export function interrupted(session: ResearchSession, now = Date.now()): ResearchSession {
  const agents = session.agents.map((a) => (a.state === "working" ? { ...a, state: "suspended" as const, reason: "The app closed while it worked." } : a));
  return { ...session, agents, stage: "suspended", stop: { kind: "restart", detail: "The app closed while the session was running." }, finishedAt: session.finishedAt ?? now };
}
