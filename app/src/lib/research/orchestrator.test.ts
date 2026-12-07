// Research sessions run end to end against a scripted provider: recruitment of any size,
// dependencies, provider-aware concurrency, steering, the budget's hard limits, stopping and
// continuing, failures, the Council and escalation. Nothing here calls a model.

import { describe, expect, it } from "vitest";
import { Handles, type AgentEnv } from "../agent";
import { InferenceManager } from "../inference";
import type { AgentChange, Doc, ModelInfo, Provider } from "../types";
import { DEFAULT_RESEARCH, type BudgetLimits, type ResearchSettings } from "./budget";
import { plainReport } from "./describe";
import { interrupted, newSession, runResearch } from "./orchestrator";
import { COUNCIL_ROLES } from "./roles";
import { scriptedTransport, type Script, type ScriptedCall, type ScriptedRequest } from "./scripted";
import type { AgentInstance, ResearchSession } from "./types";

const efforts = (...ids: string[]) => ids.map((id) => ({ id, description: null }));
const MODELS: ModelInfo[] = [
  { provider: "chatgpt", id: "large", name: "Large", detail: null, vision: true, tools: true, efforts: efforts("low", "medium", "high"), defaultEffort: "medium" },
  { provider: "chatgpt", id: "large-mini", name: "Large mini", detail: null, vision: true, tools: true, efforts: efforts("low", "medium", "high"), defaultEffort: "medium" },
  { provider: "ollama", id: "local", name: "Local", detail: null, vision: false, tools: true, efforts: [], defaultEffort: null },
];

const LIMITS: BudgetLimits = { requests: 80, coordination: 40, ms: 10 * 60_000, concurrent: 3, toolCalls: 200 };

const REQUEST = "Prove that every prime $p > 2$ is odd.";
const STATEMENT = "Every prime $p > 2$ is odd.";
const PROOF = "If $p > 2$ were even, then $2 \\mid p$ with $1 < 2 < p$, so $p$ would not be prime.";

const read: ScriptedCall = { name: "read_findings", args: {} };
const record = (args: Record<string, unknown> = {}): ScriptedCall => ({ name: "record_finding", args: { kind: "result", title: "Odd primes", statement: STATEMENT, evidence: PROOF, ...args } });
const assess = (finding: string, stance: string, argument: string): ScriptedCall => ({ name: "assess_finding", args: { finding, stance, argument } });
const reading = (n: number) => Array.from({ length: n }, () => ({ calls: [read] }));

function document(): Doc {
  return {
    id: "doc",
    projectId: "project",
    title: "Odd primes",
    lede: "",
    blocks: [
      { id: "b1", source: "**Theorem.** All primes bigger than two are odd." },
      { id: "b2", source: "*Proof.* To do." },
    ],
    threads: [],
    revision: 1,
    createdAt: 0,
    updatedAt: 0,
    status: "draft",
    pending: 0,
  };
}

interface Run {
  session: ResearchSession;
  transport: ReturnType<typeof scriptedTransport>;
  reply: string;
  doc: Doc;
  changes: AgentChange[];
}

async function run(
  script: Script,
  o: {
    mode?: "seminar" | "council";
    provider?: Provider;
    limits?: Partial<BudgetLimits>;
    settings?: Partial<ResearchSettings>;
    facilities?: { lean: boolean; literature: boolean };
    session?: ResearchSession;
    doc?: Doc;
    stopWhen?: (requests: ScriptedRequest[]) => boolean;
  } = {},
): Promise<Run> {
  const provider = o.provider ?? "chatgpt";
  const session =
    o.session ??
    newSession({
      mode: o.mode ?? "seminar",
      model: { provider, model: provider === "ollama" ? "local" : "large" },
      ...(provider === "ollama" ? {} : { effort: "high" }),
      limits: { ...LIMITS, ...o.limits },
      leanReady: false,
    });
  const transport = scriptedTransport(script);
  const inference = new InferenceManager({ transport, sleep: async () => {} });
  let doc = o.doc ?? document();
  const handles = new Handles(doc.blocks);
  const changes: AgentChange[] = [];
  let reply = "";
  const transact: AgentEnv["transact"] = async (fn) => {
    const next = fn(doc);
    doc = next.doc;
    return next.result;
  };
  await runResearch({
    session,
    doc: async () => doc,
    handles,
    environment: () => ({
      transact,
      read: async () => doc,
      documents: [],
      lean: async () => {
        throw new Error("Lean isn't set up here.");
      },
      origin: { threadId: "thread", messageId: "message" },
      seen: new Map(),
    }),
    transact,
    conversation: [{ role: "user", content: REQUEST }],
    request: REQUEST,
    images: [],
    facilities: o.facilities ?? { lean: false, literature: false },
    models: MODELS,
    settings: { ...DEFAULT_RESEARCH, ...o.settings },
    attribution: {},
    inference,
    record: (made) => {
      changes.push(...made);
      return changes.length - made.length;
    },
    leanChecks: [],
    stopped: () => o.stopWhen?.(transport.requests) ?? false,
    onRequest: () => {},
    onChange: () => {},
    onReply: (text) => (reply = text),
  });
  return { session, transport, reply, doc, changes };
}

const team = (s: ResearchSession) => s.agents.filter((a) => a.recruitedBy !== "runtime");
const agentNamed = (s: ResearchSession, name: string) => s.agents.find((a) => a.name === name) as AgentInstance;
const first = (t: Run["transport"], who: string) => t.requests.findIndex((r) => r.who === who);
const last = (t: Run["transport"], who: string) => t.requests.map((r) => r.who).lastIndexOf(who);
const said = (r: ScriptedRequest) => r.messages.map((m) => String(m.content ?? "")).join("\n");

describe("a research session", () => {
  it("recruits a team of any size, runs it in dependency order within the provider's concurrency, and writes up", async () => {
    const script: Script = {
      plan: {
        assessment: { complexity: "moderate", ambiguity: "low", strategies: ["a parity argument", "contradiction"], expertise: ["elementary number theory"], computation: "helpful", formal: "none", notes: "" },
        agents: [
          { key: "direct", role: "prover", specialization: "elementary number theory", objective: "Prove it from the definition of a prime.", blocks: ["B1"] },
          { key: "contra", role: "Prover", specialization: "proof by contradiction", objective: "Prove it by contradiction." },
          { key: "numbers", role: "numerical-analyst", objective: "Check it for the primes below 1000." },
          { key: "hunt", role: "counterexample_hunter", objective: "Look for a counterexample among small primes." },
          { key: "review", role: "Skeptic", objective: "Review the provers' proofs.", after: ["direct", "contra"] },
          { key: "edit", role: "editor", objective: "Tidy the theorem's wording.", after: ["review"], blocks: ["B1"] },
        ],
      },
      agents: {
        Prover: { turns: [{ calls: [read] }, { calls: [record()] }], report: "Recorded the parity proof." },
        "Prover 2": { turns: [{ calls: [read] }, { calls: [record({ evidence: "Suppose $p = 2k$; then $2 \\mid p$, so $p = 2$." })] }], report: "The same theorem, by contradiction." },
        "Numerical Analyst": { turns: [{ calls: [read] }], report: "Every prime below 1000 except 2 is odd." },
        "Counterexample Hunter": { turns: [{ calls: [read] }], report: "No counterexample among small primes." },
        Skeptic: { turns: [{ calls: [read] }, { calls: [assess("F1", "supports", "An even prime is divisible by 2, so it is 2: the argument is complete.")] }], report: "F1 holds." },
        Editor: { turns: [{ calls: [{ name: "edit_block", args: { block: "B1", text: "**Theorem.** Every prime $p > 2$ is odd." } }] }], report: "Tidied B1." },
      },
      synthesis: "Every prime $p > 2$ is odd (F1, established informally).",
    };
    const { session: s, transport, reply, doc, changes } = await run(script);

    expect(s.stage).toBe("done");
    expect(s.stop).toEqual({ kind: "completed", detail: "The work is done." });
    expect(reply).toBe(script.synthesis);

    // Six agents, two of them Provers, each finished.
    const recruited = team(s);
    expect(recruited.map((a) => a.name)).toEqual(["Prover", "Prover 2", "Numerical Analyst", "Counterexample Hunter", "Skeptic", "Editor"]);
    expect(recruited.every((a) => a.state === "completed" && a.recruitedBy === "chair")).toBe(true);
    expect(recruited[1]).toMatchObject({ role: "prover", specialization: "proof by contradiction" });

    // Each started only after what it depends on had finished.
    expect(first(transport, "Skeptic")).toBeGreaterThan(Math.max(last(transport, "Prover"), last(transport, "Prover 2")));
    expect(first(transport, "Editor")).toBeGreaterThan(last(transport, "Skeptic"));
    // Independent work overlapped, never beyond the three at once the settings allow.
    expect(transport.most()).toBeGreaterThan(1);
    expect(transport.most()).toBeLessThanOrEqual(3);

    // Deep work at the person's effort; light work on the smaller model, at low effort.
    expect(recruited[0]).toMatchObject({ model: { provider: "chatgpt", model: "large" }, effort: "high" });
    expect(recruited[4]).toMatchObject({ model: { model: "large" }, effort: "medium" });
    expect(recruited[5]).toMatchObject({ model: { provider: "chatgpt", model: "large-mini" }, effort: "low" });

    // The second Prover's identical result corroborates the first; the Skeptic's review establishes it.
    expect(s.findings).toHaveLength(1);
    expect(s.findings[0]).toMatchObject({ id: "F1", status: "established" });
    expect(s.findings[0].corroborations).toHaveLength(1);

    // Every request is accounted for, with the provider's own counts.
    expect(s.spent.requests).toBe(transport.requests.length);
    expect(s.spent.coordination).toBe(transport.requests.filter((r) => r.kind !== "agent").length);
    expect(s.usage).toMatchObject({ requests: transport.requests.length, reported: transport.requests.length, estimatedInputTokens: 0, failed: 0 });
    expect(recruited.reduce((n, a) => n + a.usage.requests, 0)).toBe(transport.requests.filter((r) => r.kind === "agent").length);

    // The Editor's change is in the document, and kept for Undo.
    expect(doc.blocks[0].source).toBe("**Theorem.** Every prime $p > 2$ is odd.");
    expect(changes).toHaveLength(1);
    expect(agentNamed(s, "Editor").changed).toBe(1);
  });

  it("recruits only what the budget can carry, and says why it declined the rest", async () => {
    const { session: s, transport } = await run(
      {
        plan: {
          agents: [
            { role: "prover", objective: "Prove it." },
            { role: "skeptic", objective: "Review the proof." },
            { role: "counterexample-hunter", objective: "Look for a counterexample." },
            { role: "numerical-analyst", objective: "Check small primes." },
          ],
        },
        agents: { Prover: { turns: [{ calls: [record()] }] }, Skeptic: { turns: [{ calls: [read] }] } },
      },
      { limits: { requests: 10, coordination: 4 }, settings: { councilEscalation: false } },
    );
    expect(team(s).map((a) => a.name)).toEqual(["Prover", "Skeptic"]);
    const declined = s.events.filter((e) => e.kind === "declined").map((e) => e.text);
    expect(declined).toEqual([
      "Didn't recruit a Counterexample Hunter: the budget has no room for another agent.",
      "Didn't recruit a Numerical Analyst: the budget has no room for another agent.",
    ]);
    // What the two were given fits in what was left after the plan, less one for the Chair.
    expect(team(s).reduce((n, a) => n + a.allocation.rounds, 0)).toBeLessThanOrEqual(10 - 1 - 1 - 1);
    expect(transport.requests.length).toBeLessThanOrEqual(10);
    expect(s.stage).toBe("done");
  });

  it("serves Ollama one request at a time, and keeps estimates apart when the provider reports no counts", async () => {
    const { session: s, transport } = await run(
      {
        plan: {
          agents: [
            { role: "prover", objective: "Prove it." },
            { role: "counterexample-hunter", objective: "Look for a counterexample." },
            { role: "numerical-analyst", objective: "Check small primes." },
          ],
        },
        agents: { Prover: { turns: [{ calls: [record()] }] }, "Counterexample Hunter": { turns: [{ calls: [read] }] }, "Numerical Analyst": { turns: [{ calls: [read] }] } },
        reportUsage: false,
      },
      { provider: "ollama", settings: { councilEscalation: false } },
    );
    expect(s.stage).toBe("done");
    expect(team(s).every((a) => a.state === "completed")).toBe(true);
    expect(transport.most()).toBe(1);
    // Nothing reported, so nothing is presented as counted: every figure is an estimate.
    expect(s.usage.reported).toBe(0);
    expect(s.usage.inputTokens).toBe(0);
    expect(s.usage.estimatedInputTokens).toBeGreaterThan(0);
    expect(s.calls.every((c) => c.estimated && !c.reported)).toBe(true);
  });

  it("brings an agent's call for help to the Chair, who recruits for it and retires an agent no longer needed", async () => {
    const { session: s, transport } = await run(
      {
        plan: {
          agents: [
            { key: "p", role: "prover", objective: "Prove it." },
            { key: "s", role: "skeptic", objective: "Review the proof.", after: ["p"] },
          ],
        },
        agents: {
          Prover: { turns: [{ calls: [{ name: "request_help", args: { need: "Someone should search small primes for a counterexample." } }] }, { calls: [record()] }] },
          "Counterexample Hunter": { turns: [{ calls: [assess("F1", "supports", "Every prime below 100 other than 2 is odd, as F1 says.")] }] },
        },
        steer: [
          {
            actions: [
              { action: "recruit", role: "counterexample-hunter", objective: "Search the small primes for a counterexample.", why: "The Prover asked for it." },
              { action: "retire", agent: "Skeptic", why: "The search will review F1." },
            ],
            answered: ["H1"],
          },
        ],
      },
      { settings: { councilEscalation: false } },
    );
    const steer = transport.requests.find((r) => r.kind === "steer")!;
    expect(said(steer)).toContain("Someone should search small primes for a counterexample.");
    expect(agentNamed(s, "Counterexample Hunter")).toMatchObject({ recruitedBy: "chair", state: "completed" });
    expect(agentNamed(s, "Skeptic")).toMatchObject({ state: "retired", reason: "The search will review F1." });
    expect(first(transport, "Skeptic")).toBe(-1);
    expect(s.help[0].answered).toBe("retired Skeptic; recruited Counterexample Hunter");
    expect(s.findings[0].status).toBe("established");
    expect(s.stage).toBe("done");
  });

  it("redirects an agent to a new objective and concludes when the Chair says so", async () => {
    const redirect = "Explain why the case $p = 2$ is excluded.";
    const { session: s, transport } = await run(
      {
        plan: { agents: [{ role: "prover", objective: "Prove it." }] },
        agents: { Prover: { turns: [{ calls: [record()] }, { say: "Proved it." }, { say: "For $p = 2$ the hypothesis $p > 2$ fails." }] } },
        steer: [{ actions: [{ action: "redirect", agent: "Prover", objective: redirect, why: "The boundary case." }] }, { actions: [{ action: "conclude", why: "The question is answered." }] }],
      },
      { settings: { councilEscalation: false } },
    );
    const prover = agentNamed(s, "Prover");
    expect(prover).toMatchObject({ objective: redirect, runs: 2, state: "completed" });
    expect(said(transport.requests[last(transport, "Prover")])).toContain(`The Chair has redirected you. Your objective now: ${redirect}`);
    expect(s.events.some((e) => e.kind === "redirected")).toBe(true);
    expect(s.stop).toEqual({ kind: "completed", detail: "The Chair concluded." });
    expect(s.stage).toBe("done");
  });

  it("stops at the request limit with the synthesis still paid for, and continues where it stopped", async () => {
    // The Chair asks the Council to review its plan, which takes what the Prover was allotted:
    // the ledger, not the allotment, is what holds the session to its limit.
    const limits = { requests: 16, coordination: 10, concurrent: 1 };
    const first1 = await run(
      {
        plan: { agents: [{ role: "prover", objective: "Prove it." }], council: true },
        agents: { Prover: { turns: reading(30) } },
        synthesis: "The Prover had not finished when the budget ran out.",
      },
      { limits },
    );
    const s = first1.session;
    expect(s.council[0]).toMatchObject({ trigger: { kind: "chair" }, status: "done" });
    expect(s.stop?.kind).toBe("requests");
    expect(s.stage).toBe("suspended");
    expect(s.spent.requests).toBe(16);
    expect(first1.transport.requests).toHaveLength(16);
    expect(first1.transport.requests[15].kind).toBe("synthesis");
    expect(first1.reply).toBe("The Prover had not finished when the budget ran out.");
    const prover = agentNamed(s, "Prover");
    expect(prover.state).toBe("suspended");
    expect(prover.reason).toBe("The session's request limit (16) is reached.");
    expect(prover.notes).toContain("Read the findings");

    // Continue, as the collaborator does: a new run, under the limits in Settings.
    const resumed: ResearchSession = { ...structuredClone(s), runs: s.runs + 1, limits: { ...LIMITS, ...limits }, stage: "investigating", finishedAt: undefined };
    const second = await run(
      { agents: { Prover: { turns: [{ calls: [record()] }] } }, synthesis: "Every prime $p > 2$ is odd (F1)." },
      { session: resumed, doc: first1.doc, limits },
    );
    const s2 = second.session;
    expect(second.transport.requests[0].kind).toBe("steer");
    expect(said(second.transport.requests[0])).toContain("The session resumes after it stopped: The session's request limit (16) is reached.");
    expect(said(second.transport.requests[first(second.transport, "Prover")])).toContain("You were stopped part-way and are resuming.");
    expect(s2.stage).toBe("done");
    expect(s2.runs).toBe(2);
    expect(agentNamed(s2, "Prover")).toMatchObject({ state: "completed", runs: 2 });
    expect(s2.findings[0].id).toBe("F1");
    // The limits are the run's; what the session spent is the sum of its runs.
    expect(s2.thisRun?.requests).toBe(second.transport.requests.length);
    expect(s2.spent.requests).toBe(16 + second.transport.requests.length);
    expect(second.reply).toBe("Every prime $p > 2$ is odd (F1).");
  });

  it("stops at the tool-call limit and still writes up", async () => {
    const { session: s, reply } = await run({ plan: { agents: [{ role: "prover", objective: "Prove it." }] }, agents: { Prover: { turns: reading(10) } }, synthesis: "Stopped early." }, { limits: { toolCalls: 2 } });
    expect(s.stop?.kind).toBe("tools");
    expect(s.spent.toolCalls).toBe(2);
    expect(s.stage).toBe("suspended");
    expect(agentNamed(s, "Prover").state).toBe("suspended");
    expect(reply).toBe("Stopped early.");
  });

  it("stops when the person stops it, without a synthesis, and reports what the team found", async () => {
    const { session: s, transport, reply } = await run(
      {
        plan: {
          agents: [
            { role: "prover", objective: "Prove it." },
            { role: "skeptic", objective: "Look for gaps." },
          ],
        },
        agents: { Prover: { turns: [{ calls: [record()] }, ...reading(10)] }, Skeptic: { turns: reading(10) } },
      },
      { stopWhen: (requests) => requests.length >= 6 },
    );
    expect(s.stage).toBe("stopped");
    expect(s.stop?.kind).toBe("user");
    expect(transport.requests.some((r) => r.kind === "synthesis")).toBe(false);
    expect(team(s).every((a) => a.state === "suspended")).toBe(true);
    expect(reply).toBe(plainReport(s));
    expect(reply).toContain("F1");
    expect(reply).toContain("Continue picks up where it stopped");
  });

  it("suspends when the provider's allowance runs out, and reports without it", async () => {
    const { session: s, reply } = await run({
      plan: { agents: [{ role: "prover", objective: "Prove it." }] },
      agents: { Prover: { turns: [{ calls: [record()] }, { fail: "You've hit your usage limit. It resets in 3 hours.", sticky: true }] } },
    });
    expect(s.stop).toEqual({ kind: "allowance", detail: "You've hit your usage limit. It resets in 3 hours." });
    expect(s.stage).toBe("suspended");
    expect(agentNamed(s, "Prover")).toMatchObject({ state: "suspended", reason: "You've hit your usage limit. It resets in 3 hours." });
    // The synthesis was refused too, so the runtime wrote the report itself.
    expect(reply).toBe(plainReport(s));
    expect(reply).toContain("F1");
    expect(s.usage.failed).toBe(2);
  });

  it("retries a transient failure, and counts both attempts", async () => {
    const { session: s, transport } = await run(
      { plan: { agents: [{ role: "prover", objective: "Prove it." }] }, agents: { Prover: { turns: [{ fail: "ChatGPT returned 503", failTimes: 1, calls: [record()] }] } } },
      { settings: { councilEscalation: false } },
    );
    expect(agentNamed(s, "Prover").state).toBe("completed");
    expect(s.findings[0].id).toBe("F1");
    expect(s.usage).toMatchObject({ failed: 1, retries: 1 });
    expect(s.spent.requests).toBe(transport.requests.length);
    expect(s.calls.find((c) => c.outcome === "failed")?.error).toBe("ChatGPT returned 503");
  });

  it("tells the Chair when an agent fails, so it can try another", async () => {
    const { session: s, transport } = await run(
      {
        plan: { agents: [{ role: "prover", objective: "Prove it directly." }] },
        agents: { Prover: { turns: [{ fail: "The model refused the request." }] }, "Prover 2": { turns: [{ calls: [record()] }] } },
        steer: [{ actions: [{ action: "recruit", role: "prover", specialization: "a second attempt", objective: "Prove it by contradiction.", why: "The first attempt failed." }] }],
      },
      { settings: { councilEscalation: false } },
    );
    expect(agentNamed(s, "Prover")).toMatchObject({ state: "failed", error: "The model refused the request.", failures: 1 });
    expect(said(transport.requests.find((r) => r.kind === "steer")!)).toContain("Prover failed: The model refused the request.");
    expect(agentNamed(s, "Prover 2")).toMatchObject({ state: "completed", specialization: "a second attempt" });
    expect(s.findings[0].by).toBe(agentNamed(s, "Prover 2").id);
    expect(s.stage).toBe("done");
  });

  it("gives the request to the Generalist when the plan names nobody", async () => {
    const { session: s, transport } = await run(
      { agents: { Generalist: { turns: [{ calls: [{ name: "read_document", args: {} }] }], report: "Every prime $p > 2$ is odd, since an even prime is 2." } } },
      { settings: { councilEscalation: false } },
    );
    const plans = transport.requests.filter((r) => r.kind === "plan");
    expect(plans).toHaveLength(2);
    expect(said(plans[1])).toContain("Call plan_research with your assessment and the team.");
    expect(agentNamed(s, "Generalist")).toMatchObject({ recruitedBy: "chair", state: "completed" });
    expect(s.events.some((e) => e.text === "The plan named nobody, so Generalist takes the request as a whole.")).toBe(true);
    // The Generalist works as in Auto mode: on the document, not with the team's findings.
    const tools = transport.requests[first(transport, "Generalist")].tools;
    expect(tools).toContain("edit_block");
    expect(tools).not.toContain("record_finding");
    expect(s.stage).toBe("done");
  });

  it("declines roles it doesn't know or can't field here, and falls back to the Generalist", async () => {
    const { session: s } = await run(
      {
        plan: {
          agents: [
            { role: "Wizard", objective: "Divine the answer." },
            { role: "formalizer", objective: "Formalize it in Lean." },
            { role: "chief-verifier", objective: "Verify it." },
          ],
        },
      },
      { settings: { councilEscalation: false } },
    );
    expect(s.events.filter((e) => e.kind === "declined").map((e) => e.text)).toEqual([
      "There is no role called Wizard.",
      "Didn't recruit a Formalizer: Formalizer needs Lean, which isn't set up on this computer.",
      "Didn't recruit a Chief Verifier: Chief Verifier isn't recruited by the Chair.",
    ]);
    expect(s.events.some((e) => e.text === "None of the agents the plan named could be recruited, so Generalist takes the request as a whole.")).toBe(true);
    expect(team(s).map((a) => a.name)).toEqual(["Generalist"]);
    expect(s.stage).toBe("done");
  });

  it("marks a session the app closed under as suspended, so it can be continued", async () => {
    const { session } = await run({ plan: { agents: [{ role: "prover", objective: "Prove it." }] } }, { settings: { councilEscalation: false } });
    const live: ResearchSession = { ...structuredClone(session), stage: "investigating" };
    live.agents.find((a) => a.name === "Prover")!.state = "working";
    const after = interrupted(live, 7);
    expect(after.stage).toBe("suspended");
    expect(after.stop?.kind).toBe("restart");
    expect(agentNamed(after, "Prover")).toMatchObject({ state: "suspended", reason: "The app closed while it worked." });
  });
});

describe("the Council", () => {
  const ADVICE = {
    "Research Director": { assessment: "Director: one Prover suffices.", concerns: [], recommendations: [{ action: "continue", why: "The plan fits the request." }] },
    Methodologist: { assessment: "Methodologist: a parity argument is the right method.", concerns: ["Say why $2$ is excluded."], recommendations: [] },
    "Chief Skeptic": { assessment: "Chief Skeptic: the claim is surely true.", concerns: [], recommendations: [{ action: "conclude", why: "It is obviously true." }] },
    "Chief Verifier": {
      assessment: "Chief Verifier: F1 is correct.",
      concerns: [],
      recommendations: [{ action: "verify", finding: "F1", requirement: "An independent Proof Auditor checks the parity step.", why: "Correct is not yet reviewed." }],
    },
  };

  it("in Council mode, forms positions independently, then reviews them, and never settles a finding by its opinions", async () => {
    const { session: s, transport, reply } = await run(
      {
        plan: { assessment: { complexity: "routine", ambiguity: "low", strategies: ["parity"], expertise: [], computation: "none", formal: "none", notes: "" }, agents: [{ role: "prover", objective: "Prove it." }] },
        agents: { Prover: { turns: [{ calls: [record()] }] } },
        advise: ADVICE,
        synthesis: "F1 is proposed, not yet reviewed.",
      },
      { mode: "council" },
    );
    expect(s.council.map((c) => c.trigger.kind)).toEqual(["mode", "final"]);
    const roleOf = (id: string) => s.agents.find((a) => a.id === id)!.role;
    const [mode, final] = s.council;
    // Formal work wasn't called for, so the Chief Verifier sat out the first; the final had no conflict to adjudicate.
    expect(mode.members.map(roleOf)).toEqual(["research-director", "methodologist", "chief-skeptic"]);
    expect(final.members.map(roleOf)).toEqual(["chief-verifier", "chief-skeptic"]);
    expect(mode.positions.filter((p) => p.round === "independent")).toHaveLength(3);
    expect(mode.positions.filter((p) => p.round === "review")).toHaveLength(3);
    expect(mode.status).toBe("done");
    expect(mode.outcome).toBe("The Chair continued as planned.");

    // Independent positions are formed without sight of anyone's; in review, each member sees
    // the others' positions from the same sitting, and not its own.
    const assessments = Object.values(ADVICE).map((a) => a.assessment);
    const nameOf = (id: string) => s.agents.find((a) => a.id === id)!.name;
    let independent = 0;
    let reviews = 0;
    for (const r of transport.requests.filter((x) => x.kind === "council" && x.round === 0)) {
      const content = said(r);
      const sitting = content.includes(mode.trigger.detail) ? mode : final;
      if (content.includes("Form your own position independently")) {
        independent += 1;
        for (const text of assessments) expect(content).not.toContain(text);
      } else {
        reviews += 1;
        expect(content).toContain("The other members' independent positions:");
        for (const p of sitting.positions.filter((x) => x.round === "independent")) {
          if (nameOf(p.by) === r.who) expect(content).not.toContain(p.assessment);
          else expect(content).toContain(p.assessment);
        }
      }
    }
    expect([independent, reviews]).toEqual([5, 5]);

    // Every member called F1 true; it stays proposed, with the Chief Verifier's requirement on it.
    expect(s.findings[0]).toMatchObject({ id: "F1", status: "proposed", requirement: "An independent Proof Auditor checks the parity step." });
    // The Council advises; the Chair decides: it didn't conclude on the Chief Skeptic's word.
    expect(agentNamed(s, "Prover").state).toBe("completed");
    // The members are the runtime's, one per role across sittings, and not on the team.
    const members = s.agents.filter((a) => COUNCIL_ROLES.includes(a.role));
    expect(members.every((a) => a.recruitedBy === "runtime")).toBe(true);
    expect(members.filter((a) => a.role === "chief-skeptic")).toHaveLength(1);
    expect(team(s).map((a) => a.name)).toEqual(["Prover"]);
    expect(reply).toBe("F1 is proposed, not yet reviewed.");
    expect(s.stage).toBe("done");
  });

  it("is convened in a Seminar when reviewers disagree, and an Adjudicator's ruling settles the objection", async () => {
    const { session: s } = await run({
      plan: {
        agents: [
          { key: "p", role: "prover", objective: "Prove it." },
          { key: "s", role: "skeptic", objective: "Review the proof.", after: ["p"] },
          { key: "h", role: "counterexample-hunter", objective: "Attack the proof.", after: ["s"] },
        ],
      },
      agents: {
        Prover: { turns: [{ calls: [record()] }] },
        Skeptic: { turns: [{ calls: [assess("F1", "supports", "The parity argument is complete.")] }] },
        "Counterexample Hunter": { turns: [{ calls: [assess("F1", "challenges", "The case $p = 2$ is not covered.")] }] },
      },
      councilCalls: { Adjudicator: [assess("F1", "resolves", "The statement assumes $p > 2$, so $p = 2$ is excluded.")] },
    });
    expect(s.events.some((e) => e.kind === "conflict")).toBe(true);
    expect(s.council).toHaveLength(1);
    expect(s.council[0].trigger.kind).toBe("conflict");
    expect(s.council[0].members.map((id) => s.agents.find((a) => a.id === id)!.role)).toEqual(["adjudicator", "chief-skeptic", "chief-verifier"]);
    const f = s.findings[0];
    const objection = f.assessments.find((a) => a.stance === "challenges")!;
    expect(objection.resolvedBy?.by).toBe(s.agents.find((a) => a.role === "adjudicator")!.id);
    expect(f.status).toBe("established");
    expect(s.stage).toBe("done");
  });

  it("reviews a significant claim once it is established, unless escalation is off", async () => {
    const script: Script = {
      plan: {
        agents: [
          { key: "p", role: "prover", objective: "Prove it." },
          { key: "s", role: "skeptic", objective: "Review the proof.", after: ["p"] },
        ],
      },
      agents: { Prover: { turns: [{ calls: [record({ significant: true })] }] }, Skeptic: { turns: [{ calls: [assess("F1", "supports", "Complete.")] }] } },
    };
    const on = await run(script);
    expect(on.session.council.map((c) => c.trigger.kind)).toEqual(["significance"]);
    expect(on.session.council[0].members.map((id) => on.session.agents.find((a) => a.id === id)!.role)).toEqual(["chief-verifier", "chief-skeptic"]);
    const off = await run(script, { settings: { councilEscalation: false } });
    expect(off.session.council).toEqual([]);
    expect(off.session.findings[0].status).toBe("established");
  });
});
