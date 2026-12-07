// Which model and reasoning effort each agent gets. The person's model and effort are the
// session's policy: an agent never gets a stronger effort than the person chose, nor a model
// from another provider. Within that, effort follows the work (deep for proofs, audits and
// formalization; less for lookups and edits), steps back up after a failure, and steps down as
// the budget runs low; light work may go to a smaller model of the same provider, when the
// person allows it and that model can call tools.

import type { ModelInfo, ModelRef } from "../types";
import type { ResearchSettings } from "./budget";
import { ROLES, type ReasoningPolicy, type RoleId } from "./roles";

export interface Route {
  model: ModelRef;
  effort?: string;
  /** Why, in a few words, for the interface. */
  why: string;
}

/** Model ids that name a provider's smaller, faster variants. */
const SMALL_MODEL = /(?:^|[-_.:\s])(mini|nano|small|lite|flash)(?:$|[-_.:\s\d])/i;

/** Efforts below which a model still reasons, in the order providers list them. */
const QUICK = new Set(["none", "minimal"]);

export interface RouteInput {
  role: RoleId;
  /** The model and effort the person chose. */
  base: ModelRef;
  baseEffort?: string;
  /** What the provider offers now. */
  models: ModelInfo[];
  settings: Pick<ResearchSettings, "routeLightTasks">;
  /** The Chair's judgement of this objective, which may differ from the role's usual. */
  difficulty?: ReasoningPolicy["tier"];
  /** Failed attempts at this objective so far. */
  failures?: number;
  /** The share of the session's requests used, 0–1. */
  budgetUsed?: number;
}

function stepDown(efforts: string[], effort: string | undefined, steps: number, floor: string | undefined): string | undefined {
  if (!effort || !efforts.length) return effort;
  let i = efforts.indexOf(effort);
  if (i < 0) return effort;
  const min = floor ? Math.max(0, efforts.indexOf(floor)) : 0;
  i = Math.max(Math.min(i, min), i - steps);
  return efforts[i];
}

export function route(input: RouteInput): Route {
  const policy = ROLES[input.role].reasoning;
  const tier = input.difficulty ?? policy.tier;
  const baseInfo = input.models.find((m) => m.provider === input.base.provider && m.id === input.base.model);
  let model = input.base;
  let info = baseInfo;
  let why = tier === "deep" ? "deep work" : tier === "light" ? "light work" : "standard work";

  if (tier === "light" && input.settings.routeLightTasks) {
    const small = input.models.find((m) => m.provider === input.base.provider && m.id !== input.base.model && SMALL_MODEL.test(m.id) && m.tools !== false);
    if (small && !SMALL_MODEL.test(input.base.model)) {
      model = { provider: small.provider, model: small.id };
      info = small;
      why += `, on ${small.name ?? small.id}`;
    }
  }

  const efforts = (info?.efforts ?? []).map((e) => e.id);
  if (!efforts.length) return { model, why };
  // The person's effort is the ceiling. On a smaller model, the nearest it offers.
  const ceiling = input.baseEffort && efforts.includes(input.baseEffort) ? input.baseEffort : (info?.defaultEffort ?? efforts[Math.floor((efforts.length - 1) / 2)]);
  const reasoningFloor = efforts.find((e) => !QUICK.has(e));
  const failures = input.failures ?? 0;
  let effort: string | undefined = ceiling;
  if (tier === "standard" && !(failures && policy.escalates)) {
    effort = stepDown(efforts, ceiling, 1, reasoningFloor);
    if (effort !== ceiling) why += ", one step below your effort";
  } else if (tier === "light") {
    effort = stepDown(efforts, ceiling, efforts.length, reasoningFloor === "low" || efforts.includes("low") ? "low" : reasoningFloor);
    if (effort !== ceiling) why += ", at low effort";
  } else if (failures && policy.escalates) {
    why += ", back at your effort after a failed attempt";
  }
  // As the budget runs low, all but deep work think less.
  if ((input.budgetUsed ?? 0) >= 0.75 && tier !== "deep") {
    const lower = stepDown(efforts, effort, 1, reasoningFloor);
    if (lower !== effort) {
      effort = lower;
      why += "; less, as the budget runs low";
    }
  }
  return { model, effort, why };
}

/** Rounds of tool calls a role gets at an effort, before the budget scales them. */
export function roundsAt(role: RoleId, effort: string | undefined): number {
  const base = ROLES[role].reasoning.rounds;
  const scale = effort === "xhigh" ? 1.75 : effort === "high" ? 1.35 : effort === "low" || effort === "minimal" || effort === "none" ? 0.75 : 1;
  return Math.max(2, Math.round(base * scale));
}
