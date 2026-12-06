// How hard the collaborator works. Providers name efforts (OpenAI's `none` … `xhigh`, Ollama's
// `none` / `think`); these are the names and notes people see. An effort sets how long the model
// reasons, and also what the collaborator is asked for and how many steps an Auto reply may take.

import type { Effort, ModelInfo, ModelRef } from "./types";

const LABELS: Record<string, string> = {
  none: "Instant",
  minimal: "Minimal",
  low: "Low",
  medium: "Medium",
  high: "High",
  think: "Thinking",
  xhigh: "Max",
};

const NOTES: Record<string, string> = {
  none: "Answers at once, without reasoning first.",
  minimal: "Barely reasons. The fastest that still thinks.",
  low: "Reasons briefly. Quick.",
  medium: "Balances reasoning and speed.",
  high: "Reasons at length. For hard problems.",
  think: "Reasons before it answers.",
  xhigh: "The most reasoning the model offers. The slowest.",
};

export function effortLabel(id: string): string {
  return LABELS[id] ?? id.charAt(0).toUpperCase() + id.slice(1);
}

export function effortNote(effort: Effort): string {
  return effort.description ?? NOTES[effort.id] ?? "";
}

/**
 * What the collaborator is asked for at an effort, beside how long the model reasons: the
 * instructions alone ask for rigour and concision whatever the effort, so a harder effort would
 * otherwise think longer and answer the same. Nothing at the usual effort.
 */
const GUIDANCE: Record<string, string> = {
  quick: `Effort: low. The mathematician wants a quick answer. Give the answer or the decisive step directly and briefly, without exploring alternatives or side cases that don't change it.`,
  high: `Effort: high. The mathematician asked for careful work and will wait for it. Check each step you rely on rather than skimming it, test claims on small cases, and look for edge cases and counterexamples before you answer. Give the whole argument: its length should follow from the work, not be cut short. In Auto mode, read back what you changed, and check formal statements with Lean wherever it applies.`,
  xhigh: `Effort: maximum. The mathematician asked for your most careful and complete work and will wait as long as it takes; being complete and right comes before being concise. Work the problem through: prove every step you rely on, redo computations a second way, try to break your own claims with counterexamples, and compare approaches, keeping the strongest. In Auto mode, take as many steps as the work needs: check with Lean wherever it applies, fix what fails and check again, and read the document back before you stop.`,
};

const QUICK = new Set(["none", "minimal", "low"]);

export function effortGuidance(effort: string | undefined): string {
  if (!effort) return "";
  return GUIDANCE[QUICK.has(effort) ? "quick" : effort] ?? "";
}

/** How many more rounds of tool calls an Auto reply or seminar member may take, by effort. */
const ROUNDS: Record<string, number> = { high: 1.5, xhigh: 2.5 };

/** The rounds a reply may take at `effort`, from the usual `base`: more for the harder efforts. */
export function roundsFor(base: number, effort: string | undefined): number {
  return Math.round(base * ((effort && ROUNDS[effort]) || 1));
}

/** Where a model's chosen effort is kept in settings. */
export function effortKey(model: ModelRef): string {
  return `${model.provider}:${model.model}`;
}

/** The effort to ask for: the one chosen for the model while it still offers it, else its
 *  default, else the middle of its range. Nothing for a model that offers no choice. */
export function resolveEffort(info: ModelInfo | null | undefined, chosen: string | undefined): string | undefined {
  const efforts = info?.efforts ?? [];
  if (!efforts.length) return undefined;
  const offered = (id: string | null | undefined) => (id && efforts.some((e) => e.id === id) ? id : undefined);
  return offered(chosen) ?? offered(info?.defaultEffort) ?? efforts[Math.floor((efforts.length - 1) / 2)].id;
}
