// A research session as it is kept in the document with the reply it belongs to: the team, the
// shared findings, the Council's deliberations, what happened when, and what was spent. It is
// written as it changes, so a session interrupted by a budget, a provider or a restart can be
// resumed without repeating what was done.

import type { AgentChange, AgentStep, LeanOutcome, ModelRef } from "../types";
import type { UsageRecord, UsageTotals } from "../usage";
import type { BudgetLimits, BudgetSpent, StopReason } from "./budget";
import type { RoleId, ToolName } from "./roles";

/**
 * Where an agent is: queued for a slot, waiting on another's result, working, suspended (by the
 * Chair, a budget or a provider; it can resume), or finished as completed, failed, retired (its
 * objective met or unproductive) or cancelled (the session stopped).
 */
export type AgentState = "queued" | "waiting" | "working" | "suspended" | "completed" | "failed" | "retired" | "cancelled";

export const FINISHED: ReadonlySet<AgentState> = new Set<AgentState>(["completed", "failed", "retired", "cancelled"]);

export interface AgentInstance {
  id: string;
  role: RoleId;
  /** Its name in the session: the role's, numbered when the role has several instances ("Prover 2"). */
  name: string;
  /** The mathematical expertise it was given, e.g. "analytic number theory". */
  specialization?: string;
  objective: string;
  /** Document blocks it concerns, by id. */
  blocks: string[];
  /** Instances whose results it needs first, by id. */
  dependsOn: string[];
  model: ModelRef;
  effort?: string;
  /** Why the runtime chose that model and effort, in a few words. */
  routing: string;
  tools: ToolName[];
  state: AgentState;
  /** Why it is in that state, when that isn't plain. */
  reason?: string;
  /** Rounds of tool calls it may use, and its place in the queue (lower goes first). */
  allocation: { rounds: number; priority: number };
  /** Rounds used, across its runs. */
  rounds: number;
  steps: AgentStep[];
  /** What it reported when it finished. */
  report?: string;
  error?: string;
  /** Changes it made to the document. */
  changed: number;
  /**
   * "chair": recruited by the Chair; "council": by the Chair, on the Council's advice; "runtime":
   * run by the runtime itself, not recruited: the Chair, the Council's members, the Synthesizer.
   */
  recruitedBy: "chair" | "council" | "runtime";
  recruitedAt: number;
  startedAt?: number;
  finishedAt?: number;
  /** Times it has been started: a redirect, a resumption or a restart starts it again. */
  runs: number;
  /** Failed attempts, which may raise its effort on the next (within the person's policy). */
  failures: number;
  /** What it had done when it was last stopped part-way, so a resumption carries on from there. */
  notes?: string;
  /** A new objective from the Chair, taken up at its next round. */
  redirect?: string;
  usage: UsageTotals;
}

export type FindingKind =
  | "result"
  | "lemma"
  | "proof"
  | "conjecture"
  | "counterexample"
  | "definition"
  | "assumption"
  | "computation"
  | "formal"
  | "literature"
  | "strategy"
  | "failed-approach"
  | "question";

/**
 * How far a finding stands. conjectured and proposed are claims nobody has checked; challenged
 * has an open objection; disproved is refuted by checked evidence; established was supported by
 * an independent review with nothing open against it (informally); verified was accepted by
 * Lean, with its formal statement audited against the intended one.
 */
export type FindingStatus = "conjectured" | "proposed" | "challenged" | "disproved" | "established" | "verified";

export const STATUS_LABELS: Record<FindingStatus, string> = {
  conjectured: "Conjectured",
  proposed: "Proposed",
  challenged: "Challenged",
  disproved: "Disproved",
  established: "Established informally",
  verified: "Verified formally",
};

/** Strongest first, for listing. */
export const STATUS_ORDER: readonly FindingStatus[] = ["verified", "established", "proposed", "conjectured", "challenged", "disproved"];

/**
 * A Lean check or a computation an agent ran, kept by the runtime so assessments can cite it
 * (L1, C2) and nobody can claim one that didn't happen.
 */
export interface EvidenceRecord {
  id: string;
  kind: "lean" | "compute";
  /** The instance that ran it. */
  by: string;
  at: number;
  /** What was checked or computed, as sent (Lean code is kept whole; a computation's arguments). */
  input: string;
  /**
   * For Lean: it accepted every proof, none resting on sorry or on axioms beyond the standard
   * three. For a computation: it ran, and for a check of a claim over cases, the claim held in all.
   */
  ok: boolean;
  /** For a computation: every number in it was exact. */
  exact?: boolean;
  /** What it found, in a line. */
  summary: string;
  /** The finding it was attached to, if any. */
  finding?: string;
}

/** Evidence cited in an assessment, as the runtime found it in its own records. */
export interface CheckedEvidence {
  kind: "lean" | "compute" | "finding";
  /** The Lean check (L1), computation (C2) or finding (F3) it refers to. */
  ref: string;
  /** The record's own verdict: Lean accepted, the computation held, or the finding is established or verified. */
  ok: boolean;
  summary: string;
}

export interface FindingAssessment {
  id: string;
  /** The instance that made it. */
  by: string;
  role: RoleId;
  stance: "supports" | "challenges" | "refutes" | "resolves";
  argument: string;
  evidence?: CheckedEvidence;
  at: number;
  /** For a challenge or refutation: who answered it, and how. Only the objector or an independent reviewer can. */
  resolvedBy?: { by: string; at: number };
}

export interface FormalRecord {
  code: string;
  outcome: LeanOutcome;
  /** Theorems Lean accepted, and axioms beyond Lean's standard three they rely on. */
  theorems: string[];
  extraAxioms: string[];
  checkedAt: number;
  /** The instance that ran the check. */
  by: string;
  /** The Statement Auditor's verdict on whether the theorem says what the finding claims. */
  audit?: { by: string; faithful: boolean; reasons: string; at: number };
}

export interface Finding {
  /** Short, for prompts: F1, F2, … */
  id: string;
  kind: FindingKind;
  title: string;
  /** Exactly as recorded. Never rewritten, summarized or compressed. */
  statement: string;
  status: FindingStatus;
  /** The instance that recorded it, and its role. */
  by: string;
  role: RoleId;
  /** What its author offered for it: the argument, the computation, the sources. */
  evidence: string;
  /** Findings it relies on. */
  dependsOn: string[];
  /** Document blocks it concerns. */
  blocks: string[];
  /** The finding it is about: a proof of F2, a counterexample to F3, a formalization of F1. */
  about?: string;
  assessments: FindingAssessment[];
  /** Agents that recorded the same statement independently, with what they offered. */
  corroborations: { by: string; evidence: string; at: number }[];
  formal?: FormalRecord;
  /** Flagged as a main or surprising result: it gets the strongest review. */
  significant?: boolean;
  /** What it must have before it is presented as settled, set by the Chief Verifier or the Chair. */
  requirement?: string;
  history: { status: FindingStatus; why: string; at: number }[];
  createdAt: number;
  updatedAt: number;
}

/** A specialist's request for help, for the Chair to decide on at its next reassessment. */
export interface HelpRequest {
  id: string;
  by: string;
  role: RoleId;
  need: string;
  at: number;
  /** What the Chair did about it. */
  answered?: string;
}

/** The Chair's reading of the task before recruiting. */
export interface ResearchAssessment {
  complexity: "routine" | "moderate" | "hard" | "open";
  ambiguity: "low" | "medium" | "high";
  strategies: string[];
  expertise: string[];
  computation: "none" | "helpful" | "essential";
  formal: "none" | "helpful" | "essential";
  notes: string;
}

export interface CouncilRecommendation {
  action: "continue" | "recruit" | "redirect" | "retire" | "verify" | "conclude";
  role?: RoleId;
  specialization?: string;
  objective?: string;
  agent?: string;
  finding?: string;
  requirement?: string;
  why: string;
}

export interface CouncilPosition {
  /** The Council member, an agent of the session. */
  by: string;
  role: RoleId;
  /** Independent positions come first; reviews are written after reading the others'. */
  round: "independent" | "review";
  assessment: string;
  concerns: string[];
  recommendations: CouncilRecommendation[];
  at: number;
}

export interface CouncilSession {
  id: string;
  trigger: { kind: "mode" | "conflict" | "significance" | "stagnation" | "chair" | "final"; detail: string };
  /** The members convened, as agent ids. */
  members: string[];
  positions: CouncilPosition[];
  status: "deliberating" | "reviewing" | "deciding" | "done" | "stopped" | "failed";
  /** What the Chair did with the Council's advice. */
  outcome?: string;
  startedAt: number;
  finishedAt?: number;
}

export type ResearchEventKind =
  | "assessed"
  | "recruited"
  | "declined"
  | "started"
  | "completed"
  | "failed"
  | "retired"
  | "redirected"
  | "suspended"
  | "resumed"
  | "council"
  | "verified"
  | "disproved"
  | "conflict"
  | "budget"
  | "stopped"
  | "note";

/** Something that happened, in a line, for the activity list. */
export interface ResearchEvent {
  at: number;
  kind: ResearchEventKind;
  /** The agent it concerns, if one. */
  agent?: string;
  text: string;
}

export type ResearchStage = "assessing" | "deliberating" | "investigating" | "synthesizing" | "done" | "stopped" | "suspended" | "failed";

/** Stages in which a session is still running, unless the app was closed under it. */
export const LIVE_STAGES: ReadonlySet<ResearchStage> = new Set<ResearchStage>(["assessing", "deliberating", "investigating", "synthesizing"]);

export interface ResearchSession {
  id: string;
  mode: "seminar" | "council";
  stage: ResearchStage;
  /** The model and effort the person chose: the session's policy. Agents may use less. */
  model: ModelRef;
  effort?: string;
  assessment?: ResearchAssessment;
  agents: AgentInstance[];
  findings: Finding[];
  /** Lean checks and computations agents ran, citable as evidence. */
  evidence: EvidenceRecord[];
  help: HelpRequest[];
  council: CouncilSession[];
  events: ResearchEvent[];
  /** The Chair's notes on direction, newest last. */
  direction: string[];
  /** The limits of the current run. */
  limits: BudgetLimits;
  /** Spent across every run. */
  spent: BudgetSpent;
  /** Spent in the current (or last) run, which is what its limits apply to. */
  thisRun?: BudgetSpent;
  usage: UsageTotals;
  /** Each request, newest last (the oldest are dropped past a few hundred). */
  calls: UsageRecord[];
  changes: AgentChange[];
  undone?: boolean;
  stop?: StopReason;
  /** 1, plus one for each resumption. */
  runs: number;
  /** Whether Lean was ready on this computer when the session last ran. */
  leanReady: boolean;
  startedAt: number;
  finishedAt?: number;
  /** When it was last written. */
  checkpointAt: number;
}
