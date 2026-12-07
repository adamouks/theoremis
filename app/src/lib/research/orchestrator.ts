// A research session, run: the Chair assesses the request and recruits the smallest team that
// is sufficient, the scheduler runs the team within the budget (at most so many at once, each
// after the agents whose results it needs), the Chair reassesses as results come in (recruiting,
// redirecting, retiring, convening the Council), and the Synthesizer writes the reply.
//
// The session object is the record: it is changed in place and written as it changes, so a
// session stopped by the person, a budget, the provider or a restart resumes from where it was.

import { errorMessage } from "../api";
import { remember, type AgentEnv, type Handles } from "../agent";
import { agentLoop, type Mind } from "../agentLoop";
import { inference as appInference, ProviderStopped, Refused, type InferenceManager } from "../inference";
import { newId } from "../text";
import type { AgentChange, ChatMessage, Doc, ModelInfo, ModelRef, StoredLeanCheck, ToolCall, ToolSpec } from "../types";
import { addRecord, NO_USAGE, type CollaborationMode, type UsageRecord } from "../usage";
import { BudgetLedger, NOTHING_SPENT, type BudgetLimits, type ResearchSettings, type StopReason } from "./budget";
import { describeResearch, namer, plainReport } from "./describe";
import { Findings } from "./findings";
import { ADVISE, agentMessages, chairPlanMessages, chairSteerMessages, councilMessages, PLAN_RESEARCH, STEER_RESEARCH, synthesisMessages } from "./prompts";
import { isRoleId, READ_ONLY_TOOLS, RECRUITABLE, roleFromName, ROLES, type RoleId } from "./roles";
import { route, roundsAt } from "./routing";
import { allocate, breakCycles, concurrencyFor, headroom, MIN_AGENT_REQUESTS, ready, refresh, scheduled } from "./scheduler";
import { runResearchTool, specsFor, toolNamesFor, type Facilities, type ResearchToolContext } from "./tools";
import {
  FINISHED,
  type AgentInstance,
  type CouncilPosition,
  type CouncilRecommendation,
  type CouncilSession,
  type ResearchAssessment,
  type ResearchEventKind,
  type ResearchSession,
} from "./types";

/** Requests kept on the record per session, newest last. */
const MAX_CALLS = 400;
/** How long requests still running at the time limit may finish before they are cancelled. */
const DEADLINE_GRACE_MS = 60_000;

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

export interface ResearchDeps {
  session: ResearchSession;
  /** The document as it is now. */
  doc: () => Promise<Doc>;
  handles: Handles;
  /** Each agent's view of the document: its own record of what it last read. */
  environment: (agent: AgentInstance) => AgentEnv;
  /** Changes the document outside any agent, in one read-modify-write. */
  transact: AgentEnv["transact"];
  /** The conversation, as the Chair is given it. */
  conversation: ChatMessage[];
  /** The mathematician's request: the latest turn, with its selection and attachments, as text. */
  request: string;
  /** The latest turn's images, as data URLs. */
  images: string[];
  facilities: Facilities;
  models: ModelInfo[];
  settings: ResearchSettings;
  /** What requests are recorded against; `mode` defaults to the session's. */
  attribution: { project?: string; document?: string; mode?: CollaborationMode };
  /**
   * A fixed team, for comparing ways of working: recruited as given, with no Chair to plan,
   * steer or call the Council. Absent, the Chair assembles and steers the team.
   */
  team?: TeamMember[];
  inference?: InferenceManager;
  /** Keeps changes to the document, for Undo; returns where they start in the session's changes. */
  record: (changes: AgentChange[]) => number;
  leanChecks: StoredLeanCheck[];
  stopped: () => boolean;
  onRequest: (requestId: string, active: boolean) => void;
  /** Cancels requests still running, at the deadline. */
  cancelActive?: () => void;
  /** The session changed: write it, and repaint. */
  onChange: () => void;
  /** The reply's text so far. */
  onReply: (text: string) => void;
  now?: () => number;
}

/** One agent of a fixed team: the Generalist, or any role the Chair may recruit. */
export interface TeamMember {
  role: RoleId;
  objective: string;
  specialization?: string;
  /** A name the others' `after` can refer to. */
  key?: string;
  /** Keys of members whose work this one waits for. */
  after?: string[];
}

/** A request that couldn't be made: the budget or the provider says stop. */
class Halt extends Error {
  constructor(readonly reason: StopReason) {
    super(reason.detail);
  }
}

interface Proposed {
  key?: string;
  role: RoleId;
  specialization?: string;
  objective: string;
  blocks: string[];
  after: string[];
  difficulty?: "light" | "standard" | "deep";
  by: AgentInstance["recruitedBy"];
  /** Why the Generalist takes the request alone: the Chair's plan named nobody this computer can field. */
  fallback?: string;
  /** On a fixed team, given by the configuration rather than proposed by the Chair. */
  assigned?: boolean;
}

const clip = (value: unknown, max: number) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "");
const strings = (value: unknown, max = 20) => (Array.isArray(value) ? value.filter((v): v is string => typeof v === "string").slice(0, max) : []);
const parse = (json: string): Record<string, unknown> | null => {
  try {
    const v: unknown = JSON.parse(json || "{}");
    return v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
};

export function readAssessment(raw: unknown): ResearchAssessment | undefined {
  if (!raw || typeof raw !== "object") return undefined;
  const a = raw as Record<string, unknown>;
  const pick = <T extends string>(v: unknown, options: readonly T[], fallback: T): T => (options.includes(v as T) ? (v as T) : fallback);
  return {
    complexity: pick(a.complexity, ["routine", "moderate", "hard", "open"] as const, "moderate"),
    ambiguity: pick(a.ambiguity, ["low", "medium", "high"] as const, "low"),
    strategies: strings(a.strategies, 8).map((s) => clip(s, 240)),
    expertise: strings(a.expertise, 8).map((s) => clip(s, 80)),
    computation: pick(a.computation, ["none", "helpful", "essential"] as const, "none"),
    formal: pick(a.formal, ["none", "helpful", "essential"] as const, "none"),
    notes: clip(a.notes, 800),
  };
}

/** A role the Chair named, by id or by name. */
function roleOf(value: unknown): RoleId | undefined {
  if (typeof value !== "string") return undefined;
  const id = value.trim().toLowerCase().replace(/[\s_]+/g, "-");
  if (isRoleId(id)) return id;
  return roleFromName(value);
}

/** The agents a plan_research or steer_research call proposes, as written, before admission. */
export function readProposals(items: unknown, handles: Handles, by: AgentInstance["recruitedBy"]): { proposed: Proposed[]; unknown: string[] } {
  const proposed: Proposed[] = [];
  const unknown: string[] = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const item = raw as Record<string, unknown>;
    const role = roleOf(item.role);
    const objective = clip(item.objective, 500);
    if (!role || !objective) {
      if (item.role) unknown.push(String(item.role));
      continue;
    }
    const blocks = strings(item.blocks).flatMap((h) => {
      const id = handles.id(h);
      return id ? [id] : [];
    });
    const difficulty = item.difficulty === "light" || item.difficulty === "standard" || item.difficulty === "deep" ? item.difficulty : undefined;
    proposed.push({
      key: clip(item.key, 40) || undefined,
      role,
      specialization: clip(item.specialization, 120) || undefined,
      objective,
      blocks: [...new Set(blocks)],
      after: strings(item.after).map((s) => clip(s, 60)),
      ...(difficulty ? { difficulty } : {}),
      by,
    });
  }
  return { proposed, unknown };
}

/** Runs a research session to its end, or until it is stopped. Never throws. */
export async function runResearch(deps: ResearchDeps): Promise<void> {
  const s = deps.session;
  const now = deps.now ?? Date.now;
  const manager = deps.inference ?? appInference;
  const ledger = new BudgetLedger(s.limits, s.spent, now);
  s.thisRun = ledger.thisRun();
  const findings = new Findings(s.findings, s.help, now);
  const names = namer(s);
  const histories = new Map<string, ChatMessage[]>();
  const controls = new Map<string, { redirect?: string; halt?: "retired" | "suspended" }>();
  const concurrency = concurrencyFor(s.limits.concurrent, manager.providerLimit(s.model.provider));
  const seenConflicts = new Set<string>();
  const reviewed = new Set<string>();
  let stop: StopReason | undefined;
  let concluded = false;
  let deadline: ReturnType<typeof setTimeout> | undefined;

  const event = (kind: ResearchEventKind, text: string, agent?: AgentInstance) => {
    s.events.push({ at: now(), kind, text, ...(agent ? { agent: agent.id } : {}) });
    if (s.events.length > 300) s.events.splice(0, s.events.length - 300);
  };
  const changed = () => {
    s.spent = ledger.spent();
    s.thisRun = ledger.thisRun();
    s.checkpointAt = now();
    deps.onChange();
  };
  const halt = (reason: StopReason) => {
    if (stop) return;
    stop = reason;
    event("stopped", reason.detail);
    // Requests still running at the time limit get a grace period, then are cancelled.
    if (reason.kind === "time" && deps.cancelActive) deadline = setTimeout(() => deps.cancelActive?.(), DEADLINE_GRACE_MS);
  };
  const account = (agent: AgentInstance, record: UsageRecord) => {
    agent.usage = addRecord(agent.usage, record);
    s.usage = addRecord(s.usage, record);
    s.calls.push(record);
    if (s.calls.length > MAX_CALLS) s.calls.splice(0, s.calls.length - MAX_CALLS);
  };
  const attribution = (agent: AgentInstance) => ({ role: agent.role, agent: agent.id, mode: s.mode, ...deps.attribution, session: s.id });
  const left = () => ({ requests: ledger.requestsLeft(), coordination: ledger.coordinationLeft(), minutes: ledger.timeLeft() / 60_000 });

  // -------------------------------------------------------------------------
  // The team.

  /** A runtime agent (the Chair, a Council member, the Synthesizer): one per role in a session. */
  const runtimeAgent = (role: RoleId, objective: string): AgentInstance => {
    const existing = s.agents.find((a) => a.role === role && a.recruitedBy === "runtime");
    if (existing) return existing;
    const r = route({ role, base: s.model, baseEffort: s.effort, models: deps.models, settings: deps.settings, budgetUsed: ledger.fractionUsed() });
    const agent: AgentInstance = {
      id: newId(),
      role,
      name: ROLES[role].name,
      objective,
      blocks: [],
      dependsOn: [],
      model: r.model,
      ...(r.effort ? { effort: r.effort } : {}),
      routing: r.why,
      tools: toolNamesFor(role, deps.facilities),
      state: "waiting",
      allocation: { rounds: ROLES[role].reasoning.rounds, priority: 0 },
      rounds: 0,
      steps: [],
      changed: 0,
      recruitedBy: "runtime",
      recruitedAt: now(),
      runs: 0,
      failures: 0,
      usage: { ...NO_USAGE },
    };
    s.agents.push(agent);
    return agent;
  };

  const nameFor = (role: RoleId) => {
    const n = s.agents.filter((a) => a.role === role && a.recruitedBy !== "runtime").length + 1;
    return n > 1 ? `${ROLES[role].name} ${n}` : ROLES[role].name;
  };

  /** Admits what the budget and this computer allow, and says why the rest was declined. */
  const recruit = (list: Proposed[]): { admitted: AgentInstance[]; declined: string[] } => {
    const admitted: AgentInstance[] = [];
    const declined: string[] = [];
    const keys = new Map<string, string>();
    for (const p of list) {
      const role = ROLES[p.role];
      const why = !RECRUITABLE.includes(p.role) && !((p.fallback || p.assigned) && p.role === "generalist")
        ? `${role.name} isn't recruited by the Chair`
        : role.capabilities.lean === "required" && !deps.facilities.lean
          ? `${role.name} needs Lean, which isn't set up on this computer`
          : role.capabilities.literature === "required" && !deps.facilities.literature
            ? `${role.name} needs the literature search, which isn't available`
            : headroom(s.agents, ledger) < MIN_AGENT_REQUESTS
              ? "the budget has no room for another agent"
              : "";
      if (why) {
        declined.push(`${role.name} (${p.objective.slice(0, 80)}): ${why}`);
        event("declined", `Didn't recruit a ${role.name}: ${why}.`);
        continue;
      }
      const r = route({ role: p.role, base: s.model, baseEffort: s.effort, models: deps.models, settings: deps.settings, difficulty: p.difficulty, budgetUsed: ledger.fractionUsed() });
      const agent: AgentInstance = {
        id: newId(),
        role: p.role,
        name: nameFor(p.role),
        ...(p.specialization ? { specialization: p.specialization } : {}),
        objective: p.objective,
        blocks: p.blocks,
        dependsOn: [],
        model: r.model,
        ...(r.effort ? { effort: r.effort } : {}),
        routing: r.why,
        tools: toolNamesFor(p.role, deps.facilities),
        state: "queued",
        allocation: { rounds: roundsAt(p.role, r.effort), priority: s.agents.length },
        rounds: 0,
        steps: [],
        changed: 0,
        recruitedBy: p.by,
        recruitedAt: now(),
        runs: 0,
        failures: 0,
        usage: { ...NO_USAGE },
      };
      // Dependencies by plan key, or by the name of an agent already on the team.
      const after = p.after.flatMap((ref) => {
        const id = keys.get(ref.toLowerCase()) ?? s.agents.find((a) => a.name.toLowerCase() === ref.toLowerCase())?.id;
        return id ? [id] : [];
      });
      agent.dependsOn = [...new Set(after)];
      if (p.key) keys.set(p.key.toLowerCase(), agent.id);
      s.agents.push(agent);
      admitted.push(agent);
      event(
        "recruited",
        p.fallback ? `${p.fallback}, so ${agent.name} takes the request as a whole.` : `Recruited ${agent.name}${agent.specialization ? ` (${agent.specialization})` : ""}: ${agent.objective}`,
        agent,
      );
    }
    // Share what is left among the new agents.
    const others = s.agents.filter((a) => scheduled(a) && !admitted.includes(a) && (a.state === "queued" || a.state === "waiting" || a.state === "working"));
    const available = ledger.requestsLeft() - 1 - others.reduce((n, a) => n + Math.max(0, a.allocation.rounds - a.rounds), 0);
    const shares = allocate(
      admitted.map((a) => a.allocation.rounds),
      available,
    );
    admitted.forEach((a, i) => (a.allocation.rounds = shares[i]));
    for (const [agent, dep] of breakCycles(s.agents)) event("note", `Dropped a circular dependency of ${names(agent)} on ${names(dep)}.`);
    refresh(s.agents);
    return { admitted, declined };
  };

  // -------------------------------------------------------------------------
  // Single requests: the Chair's, and the synthesis.

  const single = async (agent: AgentInstance, messages: ChatMessage[], tools: ToolSpec[], o: { final?: boolean; onText?: (text: string) => void } = {}) => {
    let text = "";
    const calls: ToolCall[] = [];
    agent.state = "working";
    agent.startedAt ??= now();
    changed();
    try {
      await manager.infer({
        model: agent.model,
        effort: agent.effort,
        messages,
        tools,
        attribution: attribution(agent),
        budget: ledger,
        coordination: true,
        final: o.final,
        cacheKey: `${s.id}:${agent.role}`,
        stopped: deps.stopped,
        onRequest: deps.onRequest,
        onRecord: (r) => account(agent, r),
        onRetry: () => {
          text = "";
          calls.length = 0;
          o.onText?.("");
        },
        onEvent: (e) => {
          if (e.type === "delta") {
            text += e.text;
            o.onText?.(text);
          } else if (e.type === "toolCall") calls.push({ id: e.id, name: e.name, arguments: e.arguments });
        },
      });
    } catch (err) {
      agent.state = "waiting";
      if (err instanceof Refused || err instanceof ProviderStopped) throw new Halt(err.reason);
      throw err;
    }
    agent.state = "waiting";
    return { text, calls };
  };

  // -------------------------------------------------------------------------
  // The Chair.

  const chair = runtimeAgent("chair", "Assess the request, recruit the team and steer it.");

  const plan = async () => {
    s.stage = "assessing";
    changed();
    const messages = chairPlanMessages({
      conversation: deps.conversation,
      doc: await deps.doc(),
      handles: deps.handles,
      facilities: deps.facilities,
      limits: s.limits,
      left: left(),
      effort: chair.effort,
      council: s.mode === "council",
    });
    let args: Record<string, unknown> | null = null;
    let conversation = messages;
    for (let attempt = 0; attempt < 2 && !args; attempt++) {
      if (attempt && ledger.coordinationLeft() < 2) break;
      const { calls, text } = await single(chair, conversation, [PLAN_RESEARCH]);
      const call = calls.find((c) => c.name === "plan_research");
      args = call ? parse(call.arguments) : null;
      if (!args) conversation = [...messages, { role: "assistant", content: text }, { role: "user", content: "Call plan_research with your assessment and the team." }];
    }
    const assessment = readAssessment(args?.assessment);
    if (assessment) {
      s.assessment = assessment;
      event("assessed", `Assessed it as ${assessment.complexity}${assessment.ambiguity !== "low" ? `, ambiguity ${assessment.ambiguity}` : ""}${assessment.strategies.length ? `; ${assessment.strategies.length} strategies` : ""}.`);
    }
    const { proposed, unknown } = readProposals(args?.agents, deps.handles, "chair");
    for (const name of unknown) event("declined", `There is no role called ${name}.`);
    // When the Chair names nobody this computer can field, the Generalist takes the request as a whole, as in Auto mode.
    const lone = (why: string): Proposed => ({ role: "generalist", objective: "Take the request as a whole.", blocks: [], after: [], by: "chair", fallback: why });
    let { admitted } = recruit(proposed.length ? proposed : [lone("The plan named nobody")]);
    if (!admitted.length && proposed.length && headroom(s.agents, ledger) >= MIN_AGENT_REQUESTS) ({ admitted } = recruit([lone("None of the agents the plan named could be recruited")]));
    if (!admitted.length) halt({ kind: "requests", detail: "The budget doesn't allow even one agent. Raise the request limit in Settings, under Research." });
    if (args?.council === true && s.mode === "seminar" && deps.settings.councilEscalation) await convene("chair", "The Chair asked the Council to review its plan.");
  };

  const steer = async (reason: string, council?: CouncilSession) => {
    if (deps.team || stop || concluded || ledger.coordinationLeft() < 1) return;
    const state = {
      request: deps.request,
      agents: s.agents,
      findings: s.findings,
      help: s.help,
      conflicts: findings.conflicts(),
      council,
      assessment: s.assessment,
      direction: s.direction,
      limits: s.limits,
      left: left(),
      reason,
      names,
    };
    const { calls, text } = await single(chair, chairSteerMessages(state, deps.facilities, chair.effort), [STEER_RESEARCH]);
    const call = calls.find((c) => c.name === "steer_research");
    const args = call ? parse(call.arguments) : null;
    if (!args) {
      if (text.trim()) s.direction.push(clip(text, 600));
      if (council) council.outcome = "The Chair took note and continued.";
      return;
    }
    const notes = clip(args.notes, 600);
    if (notes) s.direction.push(notes);
    const outcome: string[] = [];
    const recruits: unknown[] = [];
    for (const raw of Array.isArray(args.actions) ? args.actions : []) {
      const a = raw as Record<string, unknown>;
      const why = clip(a.why, 300);
      const named = typeof a.agent === "string" ? a.agent.trim().toLowerCase() : "";
      const target = named ? s.agents.find((x) => x.name.toLowerCase() === named && x.recruitedBy !== "runtime") : undefined;
      switch (a.action) {
        case "recruit":
          recruits.push(a);
          break;
        case "redirect": {
          const objective = clip(a.objective, 500);
          if (!target || !objective) break;
          target.objective = objective;
          if (target.state === "working") controls.set(target.id, { redirect: objective });
          else if (target.state !== "cancelled") {
            target.state = "queued";
            target.redirect = objective;
          }
          event("redirected", `Redirected ${target.name}: ${objective}`, target);
          outcome.push(`redirected ${target.name}`);
          break;
        }
        case "retire":
        case "suspend": {
          if (!target || FINISHED.has(target.state)) break;
          const state = a.action === "retire" ? "retired" : "suspended";
          if (target.state === "working") controls.set(target.id, { halt: state });
          else target.state = state;
          target.reason = why || (state === "retired" ? "Retired by the Chair." : "Suspended by the Chair.");
          event(state, `${state === "retired" ? "Retired" : "Suspended"} ${target.name}${why ? `: ${why}` : ""}`, target);
          outcome.push(`${state} ${target.name}`);
          break;
        }
        case "resume":
          if (target && target.state === "suspended") {
            target.state = "queued";
            target.reason = undefined;
            event("resumed", `Resumed ${target.name}.`, target);
            outcome.push(`resumed ${target.name}`);
          }
          break;
        case "verify": {
          const f = findings.get(a.finding);
          const requirement = clip(a.requirement, 300);
          if (f && requirement) {
            f.requirement = requirement;
            outcome.push(`set what ${f.id} must have`);
          }
          break;
        }
        case "escalate":
          if (!council) await convene("chair", why || "The Chair asked for the Council's view.");
          break;
        case "conclude":
          concluded = true;
          for (const x of s.agents) if (x.state === "queued" || x.state === "waiting") ((x.state = "cancelled"), (x.reason = "The Chair concluded."));
          event("note", `The Chair concluded${why ? `: ${why}` : "."}`);
          outcome.push("concluded");
          break;
      }
    }
    if (recruits.length) {
      const { proposed, unknown } = readProposals(recruits, deps.handles, council ? "council" : "chair");
      for (const name of unknown) event("declined", `There is no role called ${name}.`);
      const { admitted } = recruit(proposed);
      if (admitted.length) outcome.push(`recruited ${admitted.map((x) => x.name).join(", ")}`);
    }
    for (const id of strings(args.answered)) {
      const h = s.help.find((x) => x.id === id.toUpperCase());
      if (h) h.answered = outcome.join("; ") || notes || "Noted";
    }
    if (council) council.outcome = outcome.length ? `The Chair ${outcome.join(", ")}.` : "The Chair continued as planned.";
    changed();
  };

  // -------------------------------------------------------------------------
  // The Council.

  const COMPOSITION: Record<CouncilSession["trigger"]["kind"], RoleId[]> = {
    mode: ["research-director", "methodologist", "chief-skeptic", "chief-verifier"],
    conflict: ["adjudicator", "chief-skeptic", "chief-verifier"],
    significance: ["chief-verifier", "chief-skeptic"],
    stagnation: ["research-director", "methodologist"],
    chair: ["research-director", "methodologist", "chief-skeptic"],
    final: ["chief-verifier", "chief-skeptic", "adjudicator"],
  };

  const convene = async (kind: CouncilSession["trigger"]["kind"], detail: string) => {
    if (stop) return;
    let roles = COMPOSITION[kind];
    if (kind === "final" && !findings.conflicts().length) roles = roles.filter((r) => r !== "adjudicator");
    if (kind === "mode" && s.assessment?.formal === "none") roles = roles.filter((r) => r !== "chief-verifier");
    // Each member needs a request to form its position and one to review the others', and the Chair one to act on them.
    while (roles.length > 2 && ledger.coordinationLeft() < roles.length * 2 + 1) roles = roles.slice(0, -1);
    if (ledger.coordinationLeft() < roles.length + 1) {
      event("declined", `Didn't convene the Council (${detail}): its share of the budget is too small.`);
      return;
    }
    s.stage = "deliberating";
    const council: CouncilSession = { id: newId(), trigger: { kind, detail }, members: [], positions: [], status: "deliberating", startedAt: now() };
    s.council.push(council);
    const members = roles.map((role) => runtimeAgent(role, ROLES[role].description));
    council.members = members.map((m) => m.id);
    event("council", `Convened the Council (${members.map((m) => m.name).join(", ")}): ${detail}`);
    changed();

    const deliberate = async (member: AgentInstance, round: CouncilPosition["round"]) => {
      let position: CouncilPosition | undefined;
      const ctx = toolContext(member);
      const history = councilMessages({
        member,
        council,
        round,
        request: deps.request,
        assessment: s.assessment,
        agents: s.agents,
        findings: s.findings,
        limits: s.limits,
        spent: ledger.spent(),
        left: left(),
        names,
        facilities: deps.facilities,
      });
      member.state = "working";
      member.startedAt ??= now();
      member.runs += 1;
      const result = await agentLoop({
        model: member.model,
        effort: member.effort,
        history,
        tools: [...specsFor(member.role, member.tools), ADVISE],
        run: async (call) => {
          if (call.name !== "advise") return runResearchTool(ctx, call);
          const args = parse(call.arguments) ?? {};
          position = {
            by: member.id,
            role: member.role,
            round,
            assessment: clip(args.assessment, 1500),
            concerns: strings(args.concerns, 10).map((c) => clip(c, 300)),
            recommendations: readRecommendations(args.recommendations),
            at: now(),
          };
          return { output: "Your position is recorded. Reply with one sentence to finish.", step: { label: round === "review" ? "Gave a final position" : "Gave a position", ok: true }, changes: [] };
        },
        readOnly: READ_ONLY_TOOLS,
        steps: member.steps,
        record: deps.record,
        leanChecks: deps.leanChecks,
        mind: { reasoning: "", thought: 0 },
        maxRounds: member.allocation.rounds,
        attribution: attribution(member),
        inference: manager,
        budget: ledger,
        coordination: true,
        cacheKey: `${s.id}:${member.id}`,
        onRecord: (r) => account(member, r),
        stopped: deps.stopped,
        onRequest: deps.onRequest,
        onStream: changed,
        onStep: changed,
      });
      member.rounds += result.rounds;
      member.state = "completed";
      member.finishedAt = now();
      if (result.end === "refused" || result.end === "provider") halt(result.reason!);
      if (!position && result.said.trim()) position = { by: member.id, role: member.role, round, assessment: clip(result.said, 1500), concerns: [], recommendations: [], at: now() };
      if (position) council.positions.push(position);
      changed();
    };

    try {
      await pool(members, concurrency, (m) => deliberate(m, "independent"));
      const formed = members.filter((m) => council.positions.some((p) => p.by === m.id));
      if (formed.length >= 2 && !stop && !deps.stopped() && ledger.coordinationLeft() >= formed.length + 1) {
        council.status = "reviewing";
        changed();
        await pool(formed, concurrency, (m) => deliberate(m, "review"));
      }
      council.status = deps.stopped() || stop ? "stopped" : "deciding";
    } catch (err) {
      council.status = "failed";
      event("failed", `The Council couldn't finish: ${errorMessage(err)}`);
    }
    council.finishedAt = now();
    // Requirements the Council set are recorded at once; the rest is the Chair's to decide.
    for (const p of council.positions) {
      for (const r of p.recommendations) {
        const f = r.action === "verify" && r.requirement ? findings.get(r.finding) : undefined;
        if (f && !f.requirement) f.requirement = r.requirement;
      }
    }
    changed();
    if (council.status === "deciding") {
      if (kind !== "final") await steer("The Council has deliberated; decide what to do with its advice.", council);
      council.status = "done";
    }
    s.stage = "investigating";
    changed();
  };

  // -------------------------------------------------------------------------
  // The specialists.

  const toolContext = (agent: AgentInstance): ResearchToolContext => ({
    agent,
    env: deps.environment(agent),
    handles: deps.handles,
    findings,
    evidence: s.evidence,
    names,
    now,
  });

  const progressOf = (agent: AgentInstance) => {
    const did = agent.steps.flatMap((step) => (step.kind === "tool" && !step.pending ? [step.label] : [])).slice(-14);
    return did.length ? did.map((d) => `- ${d}`).join("\n") : "(nothing yet)";
  };

  const runAgent = async (agent: AgentInstance) => {
    agent.state = "working";
    agent.startedAt ??= now();
    agent.runs += 1;
    agent.reason = undefined;
    if (agent.failures && ROLES[agent.role].reasoning.escalates) {
      // A retry after a failure may think harder, up to the person's effort.
      const r = route({ role: agent.role, base: s.model, baseEffort: s.effort, models: deps.models, settings: deps.settings, failures: agent.failures, budgetUsed: ledger.fractionUsed() });
      agent.model = r.model;
      agent.effort = r.effort;
      agent.routing = r.why;
    }
    event(agent.runs > 1 ? "resumed" : "started", `${agent.name} ${agent.runs > 1 ? "resumed" : "started"}.`, agent);
    changed();
    const ctx = toolContext(agent);
    let history = histories.get(agent.id);
    if (history && agent.redirect) history.push({ role: "user", content: `The Chair has redirected you. Your objective now: ${agent.redirect}` });
    else if (history) history.push({ role: "user", content: "Carry on with your objective from where you stopped." });
    else {
      // What it is shown is what it has seen: a later edit to a block someone else changed since is held back.
      const doc = await deps.doc();
      remember(ctx.env, doc);
      history = agentMessages({
        agent,
        team: s.agents,
        doc,
        handles: deps.handles,
        request: deps.request,
        images: deps.images,
        findings: s.findings,
        direction: s.direction,
        facilities: deps.facilities,
        resume: agent.notes,
        names,
      });
    }
    agent.redirect = undefined;
    histories.set(agent.id, history);
    const mind: Mind = { reasoning: "", thought: 0 };
    try {
      const result = await agentLoop({
        model: agent.model,
        effort: agent.effort,
        history,
        tools: specsFor(agent.role, agent.tools),
        run: async (call) => {
          const before = new Map(s.findings.map((f) => [f.id, f.status]));
          const outcome = await runResearchTool(ctx, call);
          for (const f of s.findings) {
            const was = before.get(f.id);
            if (was === f.status) continue;
            if (f.status === "verified") event("verified", `${f.id} is formally verified: ${f.title}.`, agent);
            if (f.status === "disproved") event("disproved", `${f.id} is disproved: ${f.title}.`, agent);
          }
          if (s.findings.some((f) => f.status === "verified" && f.blocks.length)) await markVerified();
          return outcome;
        },
        readOnly: READ_ONLY_TOOLS,
        steps: agent.steps,
        record: (made) => {
          agent.changed += made.length;
          return deps.record(made);
        },
        leanChecks: deps.leanChecks,
        mind,
        maxRounds: Math.max(1, agent.allocation.rounds - agent.rounds),
        attribution: attribution(agent),
        inference: manager,
        budget: ledger,
        cacheKey: `${s.id}:${agent.id}`,
        onRecord: (r) => account(agent, r),
        stopped: deps.stopped,
        control: () => {
          const c = controls.get(agent.id);
          if (c) controls.delete(agent.id);
          return c;
        },
        onRequest: deps.onRequest,
        onStream: changed,
        onStep: changed,
      });
      agent.rounds += result.rounds;
      if (result.said.trim()) agent.report = result.said.trim();
      switch (result.end) {
        case "done":
          agent.state = "completed";
          break;
        case "limit":
          agent.state = "completed";
          agent.reason = "It used the rounds it was given.";
          break;
        case "stalled":
          agent.state = "retired";
          agent.reason = "Its last rounds brought nothing new, so it was stopped.";
          break;
        case "retired":
          agent.state = "retired";
          break;
        case "suspended":
        case "stopped":
          agent.state = "suspended";
          agent.reason ??= result.end === "stopped" ? "Stopped with the session." : "Suspended by the Chair.";
          agent.notes = progressOf(agent);
          break;
        case "refused":
        case "provider":
          agent.state = "suspended";
          agent.reason = result.reason?.detail;
          agent.notes = progressOf(agent);
          if (result.reason) halt(result.reason);
          break;
      }
    } catch (err) {
      agent.state = "failed";
      agent.error = errorMessage(err);
      agent.failures += 1;
      histories.delete(agent.id);
      event("failed", `${agent.name} failed: ${agent.error}`, agent);
    }
    if (FINISHED.has(agent.state)) {
      agent.finishedAt = now();
      if (agent.state !== "failed") event(agent.state === "retired" ? "retired" : "completed", `${agent.name} ${agent.state === "retired" ? "was retired" : "finished"}${agent.reason ? `: ${agent.reason}` : "."}`, agent);
    } else if (agent.state === "suspended") {
      event("suspended", `${agent.name} was suspended${agent.reason ? `: ${agent.reason}` : "."}`, agent);
    }
    changed();
  };

  /** Blocks whose finding is now formally verified are marked verified in the document. */
  const markVerified = async () => {
    const due = s.findings.filter((f) => f.status === "verified" && f.blocks.length);
    if (!due.length) return;
    const made = await deps.transact((doc) => {
      const changes: AgentChange[] = [];
      let blocks = doc.blocks;
      for (const f of due) {
        for (const id of f.blocks) {
          const index = blocks.findIndex((b) => b.id === id);
          const before = blocks[index];
          if (!before || before.suggestion || before.status === "verified") continue;
          const after = { ...before, status: "verified" as const, note: `checked in Lean, statement audited (${f.id})` };
          blocks = blocks.map((b, i) => (i === index ? after : b));
          changes.push({ kind: "block", blockId: id, before, after, index });
        }
      }
      return { doc: changes.length ? { ...doc, blocks } : doc, result: changes };
    });
    if (made.length) deps.record(made);
  };

  // -------------------------------------------------------------------------
  // The schedule.

  const escalations = async () => {
    if (deps.team || stop || concluded) return;
    if (s.mode !== "council" && !deps.settings.councilEscalation) return;
    const conflicts = findings.conflicts().filter((f) => !seenConflicts.has(f.id));
    if (conflicts.length) {
      conflicts.forEach((f) => seenConflicts.add(f.id));
      event("conflict", `Conflicting assessments of ${conflicts.map((f) => f.id).join(", ")}.`);
      await convene("conflict", `Agents disagree about ${conflicts.map((f) => `${f.id} (${f.title})`).join(", ")}.`);
      return;
    }
    const significant = s.findings.filter((f) => f.significant && f.status === "established" && !reviewed.has(f.id));
    if (significant.length) {
      significant.forEach((f) => reviewed.add(f.id));
      await convene("significance", `${significant.map((f) => `${f.id} (${f.title})`).join(", ")} ${significant.length === 1 ? "is a significant claim" : "are significant claims"}, established informally.`);
    }
  };

  const pump = async () => {
    s.stage = "investigating";
    changed();
    const running = new Map<string, Promise<string>>();
    let lastProgress = findings.progress();
    let quiet = 0;
    let sinceSteer = 0;
    let stagnationHeard = false;
    for (;;) {
      if (deps.stopped() && !stop) halt({ kind: "user", detail: "You stopped the session." });
      const exhausted = ledger.exhausted();
      if (exhausted && !stop) halt(exhausted);
      refresh(s.agents);
      if (!stop && !concluded) {
        for (const agent of ready(s.agents)) {
          if (running.size >= concurrency) break;
          running.set(
            agent.id,
            runAgent(agent).then(() => agent.id),
          );
        }
      }
      if (!running.size) {
        if (stop || concluded) break;
        // Everyone has finished, or waits on someone suspended: the Chair decides what next.
        const progress = findings.progress();
        quiet = progress === lastProgress ? quiet + 1 : 0;
        lastProgress = progress;
        if (quiet >= 2) {
          halt({ kind: "no-progress", detail: "The last rounds of work changed nothing in the findings, so the session stopped rather than spend more." });
          break;
        }
        if (quiet === 1 && !stagnationHeard && !deps.team && (s.mode === "council" || deps.settings.councilEscalation)) {
          stagnationHeard = true;
          await convene("stagnation", "The last round of work changed nothing in the findings.");
        } else await steer("Every agent has finished or is waiting. Recruit for what is still open, or conclude.");
        sinceSteer = 0;
        refresh(s.agents);
        if (!ready(s.agents).length) break;
        continue;
      }
      const id = await Promise.race(running.values());
      running.delete(id);
      const agent = s.agents.find((a) => a.id === id);
      if (stop || deps.stopped()) continue;
      await escalations();
      sinceSteer += 1;
      const helpOpen = s.help.some((h) => !h.answered);
      const reason = helpOpen
        ? "An agent asked for help."
        : agent?.state === "failed"
          ? `${agent.name} failed: ${agent.error?.replace(/[.\s]+$/, "")}.`
          : sinceSteer >= 3 && (running.size || ready(s.agents).length)
            ? "Several agents have reported since you last looked."
            : "";
      if (reason) {
        sinceSteer = 0;
        await steer(reason);
      }
    }
    // Wait for anything still finishing its request.
    await Promise.all(running.values());
  };

  // -------------------------------------------------------------------------
  // The synthesis.

  const synthesize = async () => {
    s.stage = "synthesizing";
    changed();
    const synth = runtimeAgent("synthesizer", "Write the reply: what the team established, how, and what remains open.");
    synth.state = "working";
    const changedLabels = s.agents.flatMap((a) => a.steps.flatMap((step) => (step.kind === "tool" && step.changed ? [`${step.label} (${a.name})`] : []))).slice(0, 40);
    try {
      const { text } = await single(
        synth,
        synthesisMessages({
          request: deps.request,
          findings: s.findings,
          agents: s.agents,
          council: s.council,
          names,
          stop: stop && stop.kind !== "user" ? stop.detail : undefined,
          changed: changedLabels,
          effort: synth.effort,
          facilities: deps.facilities,
        }),
        [],
        { final: true, onText: (t) => deps.onReply(t) },
      );
      synth.report = text;
      synth.state = "completed";
      if (!text.trim()) deps.onReply(plainReport(s));
    } catch (err) {
      synth.state = "failed";
      synth.error = errorMessage(err);
      deps.onReply(plainReport(s));
    }
    synth.finishedAt = now();
  };

  // -------------------------------------------------------------------------

  try {
    const info = deps.models.find((m) => m.provider === s.model.provider && m.id === s.model.model);
    if (info?.tools === false) throw new Halt({ kind: "provider", detail: `${info.name ?? info.id} can't call tools, which a research team needs. Choose a model that can.` });
    const first = !s.agents.some((a) => a.recruitedBy !== "runtime");
    if (first && deps.team) {
      s.stage = "assessing";
      const { admitted } = recruit(deps.team.map((m) => ({ ...m, blocks: [], after: m.after ?? [], by: "chair" as const, assigned: true })));
      if (admitted.length < deps.team.length) halt({ kind: "requests", detail: "The budget doesn't allow the whole team. Raise the request limit." });
    } else if (first) {
      await plan();
      if (s.mode === "council" && !stop) await convene("mode", "Council mode: review the Chair's plan before work starts.");
    } else {
      // Resuming: what was interrupted goes back in the queue, and the Chair looks again.
      for (const a of s.agents) if (a.state === "suspended" && a.recruitedBy !== "runtime") a.state = "queued";
      refresh(s.agents);
      await steer(`The session resumes${s.stop ? ` after it stopped: ${s.stop.detail}` : ""}.`);
    }
    s.stop = undefined;
    if (!stop) await pump();
    if (!stop && !deps.stopped() && !deps.team && s.mode === "council" && !s.council.some((c) => c.trigger.kind === "final")) {
      await convene("final", "Review the results before the synthesis.");
      if (!concluded && s.agents.some((a) => a.state === "queued")) await pump();
    }
  } catch (err) {
    if (err instanceof Halt) halt(err.reason);
    else {
      halt({ kind: "error", detail: errorMessage(err) });
      s.stage = "failed";
    }
  }
  if (deps.stopped() && !stop) halt({ kind: "user", detail: "You stopped the session." });
  if (deadline) clearTimeout(deadline);
  chair.state = "completed";
  chair.finishedAt = now();
  for (const a of s.agents) if (a.state === "working") a.state = "suspended";
  const failed = s.stage === "failed";
  s.stop = stop ?? { kind: "completed", detail: concluded ? "The Chair concluded." : "The work is done." };
  if (stop?.kind === "user") deps.onReply(plainReport(s));
  else await synthesize();
  const resumable = s.agents.some((a) => (a.state === "queued" || a.state === "waiting" || a.state === "suspended") && a.recruitedBy !== "runtime");
  s.stage = failed ? "failed" : !stop ? "done" : stop.kind === "user" ? "stopped" : resumable ? "suspended" : "done";
  s.finishedAt = now();
  changed();
}

function readRecommendations(raw: unknown): CouncilRecommendation[] {
  const out: CouncilRecommendation[] = [];
  for (const item of Array.isArray(raw) ? raw.slice(0, 12) : []) {
    const r = item as Record<string, unknown>;
    const action = ["continue", "recruit", "redirect", "retire", "verify", "conclude"].includes(r.action as string) ? (r.action as CouncilRecommendation["action"]) : undefined;
    if (!action) continue;
    const role = roleOf(r.role);
    out.push({
      action,
      ...(role ? { role } : {}),
      ...(clip(r.specialization, 120) ? { specialization: clip(r.specialization, 120) } : {}),
      ...(clip(r.objective, 400) ? { objective: clip(r.objective, 400) } : {}),
      ...(clip(r.agent, 60) ? { agent: clip(r.agent, 60) } : {}),
      ...(clip(r.finding, 12) ? { finding: clip(r.finding, 12) } : {}),
      ...(clip(r.requirement, 300) ? { requirement: clip(r.requirement, 300) } : {}),
      why: clip(r.why, 400),
    });
  }
  return out;
}

/** Runs `work` on every item, at most `limit` at a time. */
async function pool<T>(items: T[], limit: number, work: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  const lane = async () => {
    while (next < items.length) await work(items[next++]);
  };
  await Promise.all(Array.from({ length: Math.min(Math.max(1, limit), items.length) }, lane));
}

export { describeResearch };
