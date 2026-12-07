import { describe, expect, it } from "vitest";
import { Handles, runTool, type AgentEnv, type ToolOutcome } from "./agent";
import { agentLoop, type Loop } from "./agentLoop";
import { InferenceManager, type Transport } from "./inference";
import { BudgetLedger, type BudgetLimits } from "./research/budget";
import type { AgentChange, AgentStep, ChatMessage, Doc, StreamEvent, ToolCall } from "./types";
import type { UsageRecord } from "./usage";

const start: Doc = {
  id: "d1",
  projectId: "p1",
  title: "Odd sums",
  lede: "",
  blocks: [
    { id: "a", source: "**Theorem 1.** *For every $n\\ge 1$,* $\\sum_{k=1}^n (2k-1) = n^2$." },
    { id: "b", source: "*Proof.* By induction." },
  ],
  threads: [],
  revision: 1,
  createdAt: 0,
  updatedAt: 0,
  status: "open",
  pending: 0,
};

/** A provider that answers with the model's turns in order: what it says and the tools it calls. */
function scripted(turns: (StreamEvent[] | Error)[]) {
  let round = 0;
  const sent: ChatMessage[][] = [];
  const transport: Transport = {
    async stream({ messages, onEvent }) {
      sent.push(messages.map((m) => ({ ...m })));
      const turn = turns[round++] ?? [];
      if (turn instanceof Error) {
        // A failure part-way: some of the reply arrives first.
        onEvent({ type: "delta", text: "Half a th" });
        throw turn;
      }
      for (const event of turn) onEvent(event);
      return { cancelled: false };
    },
  };
  return { transport, sent, rounds: () => round };
}

const call = (id: string, name: string, args: Record<string, unknown>): StreamEvent => ({ type: "toolCall", id, name, arguments: JSON.stringify(args) });
const say = (text: string): StreamEvent => ({ type: "delta", text });

const LIMITS: BudgetLimits = { requests: 50, coordination: 10, ms: 60_000, concurrent: 3, toolCalls: 100 };

function loop(transport: Transport, o: Partial<Loop> = {}): Loop & { records: UsageRecord[] } {
  const records: UsageRecord[] = [];
  return {
    model: { provider: "chatgpt", model: "m" },
    history: [],
    tools: [],
    run: async (c) => ({ output: `ran ${c.name}`, step: { label: `Ran ${c.name}`, ok: true }, changes: [] }),
    steps: [],
    record: () => 0,
    leanChecks: [],
    mind: { reasoning: "", thought: 0 },
    maxRounds: 10,
    attribution: { role: "prover", mode: "seminar" },
    inference: new InferenceManager({ transport, sleep: async () => {} }),
    onRecord: (r) => records.push(r),
    stopped: () => false,
    onRequest: () => {},
    onStream: () => {},
    onStep: () => {},
    records,
    ...o,
  };
}

describe("the agent loop", () => {
  it("runs the tools the model calls and ties each step to the changes it made", async () => {
    const { transport } = scripted([
      [
        say("Tightening the proof."),
        call("c1", "read_document", {}),
        call("c2", "edit_block", { block: "B2", text: "*Proof.* Induct on $n$: the step adds $2n+1$." }),
        call("c3", "insert_block", { after: "B2", text: "**Remark.** The sums are the squares." }),
      ],
      [say("Done.")],
    ]);
    let doc = start;
    const env: AgentEnv = {
      async transact(fn) {
        const out = fn(doc);
        doc = out.doc;
        return out.result;
      },
      read: async () => doc,
      documents: [],
      lean: async () => {
        throw new Error("No Lean here.");
      },
      origin: { threadId: "t1", messageId: "m1" },
    };
    const handles = new Handles(start.blocks);
    // A change made earlier in the reply, so the loop's changes don't start at the beginning.
    const changes: AgentChange[] = [{ kind: "header", before: { title: "Odd", lede: "" }, after: { title: "Odd sums", lede: "" } }];
    const steps: AgentStep[] = [];
    const history: ChatMessage[] = [];

    const ended = await agentLoop(
      loop(transport, {
        history,
        steps,
        run: (c) => runTool(env, handles, c),
        record: (made) => changes.push(...made) - made.length,
      }),
    );

    expect(ended).toEqual({ end: "done", said: "Done.", rounds: 2 });
    expect(steps.map((s) => (s.kind === "text" ? s.text : `${s.name} ${s.pending ? "pending" : s.ok ? "ok" : "failed"}`))).toEqual([
      "Tightening the proof.",
      "read_document ok",
      "edit_block ok",
      "insert_block ok",
      "Done.",
    ]);
    const tools = steps.filter((s): s is Extract<AgentStep, { kind: "tool" }> => s.kind === "tool");
    // Reading changes nothing; each edit points at its own change, after the one made before.
    expect(tools.map((s) => s.changed)).toEqual([undefined, [1, 1], [2, 1]]);
    expect(changes).toHaveLength(3);
    expect(changes[1]).toMatchObject({ kind: "block", after: { source: "*Proof.* Induct on $n$: the step adds $2n+1$." } });
    expect(changes[2]).toMatchObject({ kind: "block", before: null, after: { source: "**Remark.** The sums are the squares." } });
    // The model's turns and the tools' results went back to it.
    expect(history.map((m) => m.role)).toEqual(["assistant", "tool", "tool", "tool", "assistant"]);
  });

  it("runs consecutive reads at once, and a change on its own, keeping the results in call order", async () => {
    const { transport } = scripted([[call("r1", "read_blocks", { n: 1 }), call("r2", "read_findings", {}), call("w1", "edit_block", {}), call("r3", "read_blocks", { n: 2 })], [say("Done.")]]);
    let running = 0;
    const overlaps: Record<string, number> = {};
    const history: ChatMessage[] = [];
    const run = async (c: ToolCall): Promise<ToolOutcome> => {
      running += 1;
      overlaps[c.id] = running;
      await new Promise((r) => setTimeout(r, c.id === "r1" ? 15 : 2));
      running -= 1;
      return { output: `result ${c.id}`, step: { label: c.id, ok: true }, changes: [] };
    };
    await agentLoop(loop(transport, { history, run, readOnly: new Set(["read_blocks", "read_findings"]) }));
    // The two reads ran together; the edit and the read after it each ran alone.
    expect(overlaps).toEqual({ r1: 1, r2: 2, w1: 1, r3: 1 });
    expect(history.filter((m) => m.role === "tool").map((m) => m.content)).toEqual(["result r1", "result r2", "result w1", "result r3"]);
  });

  it("answers a repeated deterministic call from the first result, and stops an agent that only repeats itself", async () => {
    const same = () => call(`c${Math.random()}`, "compute", { operation: "evaluate", expression: "2^10" });
    const { transport, rounds } = scripted([[same()], [same()], [same()], [say("never asked")]]);
    let ran = 0;
    const steps: AgentStep[] = [];
    const ended = await agentLoop(
      loop(transport, {
        steps,
        run: async () => {
          ran += 1;
          return { output: "1024", step: { label: "Computed 2^10 = 1024", ok: true }, changes: [] };
        },
      }),
    );
    expect(ran).toBe(1);
    expect(steps.filter((s) => s.kind === "tool").map((s) => s.kind === "tool" && s.label)).toEqual([
      "Computed 2^10 = 1024",
      "Repeated an earlier call: Computed 2^10 = 1024",
      "Repeated an earlier call: Computed 2^10 = 1024",
    ]);
    // Two rounds in a row with nothing new.
    expect(ended.end).toBe("stalled");
    expect(rounds()).toBe(3);
  });

  it("doesn't count a refused tool as progress", async () => {
    const { transport } = scripted([[call("a", "edit_block", {})], [call("b", "edit_block", {})], [say("never asked")]]);
    const ended = await agentLoop(loop(transport, { run: async () => ({ output: "no", step: { label: "Tried edit_block, which a Skeptic doesn't have", ok: false }, changes: [] }) }));
    expect(ended.end).toBe("stalled");
  });

  it("takes up a new objective, or stops, when the Chair says so between rounds", async () => {
    const { transport, sent } = scripted([[call("a", "read_blocks", {})], [call("b", "read_blocks", { x: 1 })], [say("Done.")]]);
    let asked = 0;
    const ended = await agentLoop(
      loop(transport, {
        control: () => {
          asked += 1;
          if (asked === 2) return { redirect: "Look for a counterexample with n even." };
          if (asked === 3) return { halt: "retired" };
          return undefined;
        },
      }),
    );
    expect(ended).toEqual({ end: "retired", said: "", rounds: 2 });
    const last = sent[1];
    expect(last[last.length - 1]).toEqual({ role: "user", content: "The Chair has redirected you. Your objective now: Look for a counterexample with n even." });
  });

  it("ends at its round limit, and when stopped", async () => {
    const { transport } = scripted([[call("a", "read_blocks", {})], [call("b", "read_blocks", { x: 1 })], [say("never asked")]]);
    expect((await agentLoop(loop(transport, { maxRounds: 2 }))).end).toBe("limit");
    expect((await agentLoop(loop(scripted([]).transport, { stopped: () => true }))).end).toBe("stopped");
  });

  it("ends as refused when the session's budget refuses its next request, having sent nothing more", async () => {
    // Two requests in all: one is held back for the session's synthesis.
    const budget = new BudgetLedger({ ...LIMITS, requests: 2 });
    const { transport, rounds } = scripted([[call("a", "read_blocks", {})], [say("never sent")]]);
    const ended = await agentLoop(loop(transport, { budget }));
    expect(ended).toMatchObject({ end: "refused", rounds: 1, reason: { kind: "requests" } });
    expect(rounds()).toBe(1);
    expect(budget.spent().requests).toBe(1);
  });

  it("ends as refused once the session's tool calls are spent, telling the model so", async () => {
    const budget = new BudgetLedger({ ...LIMITS, toolCalls: 1 });
    const { transport } = scripted([[call("a", "read_blocks", {}), call("b", "edit_block", {})], [say("never asked")]]);
    const history: ChatMessage[] = [];
    let ran = 0;
    const ended = await agentLoop(
      loop(transport, {
        budget,
        history,
        run: async () => {
          ran += 1;
          return { output: "ok", step: { label: "ok", ok: true }, changes: [] };
        },
      }),
    );
    expect(ran).toBe(1);
    expect(ended).toMatchObject({ end: "refused", reason: { kind: "tools" } });
    expect(history[history.length - 1].content).toContain("tool-call limit is reached");
  });

  it("retries a transient failure, forgetting what the failed attempt streamed", async () => {
    const { transport } = scripted([new Error("The reply dropped mid-reply."), [say("A whole thought.")]]);
    const steps: AgentStep[] = [];
    const l = loop(transport, { steps });
    const ended = await agentLoop(l);
    expect(ended).toEqual({ end: "done", said: "A whole thought.", rounds: 1 });
    expect(steps).toEqual([{ kind: "text", text: "A whole thought." }]);
    expect(l.records.map((r) => [r.outcome, r.retries])).toEqual([
      ["failed", 0],
      ["ok", 1],
    ]);
  });

  it("ends as provider when the plan's allowance runs out, and throws other failures", async () => {
    const out = scripted([new Error("You've hit your usage limit. Try again in 3 hours.")]);
    expect(await agentLoop(loop(out.transport))).toMatchObject({ end: "provider", reason: { kind: "allowance" } });
    const broken = scripted([new Error("The model doesn't exist.")]);
    await expect(agentLoop(loop(broken.transport))).rejects.toThrow("The model doesn't exist.");
  });
});
