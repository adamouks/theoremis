import { describe, expect, it, vi } from "vitest";
import { Handles, type AgentEnv } from "./agent";
import { agentLoop } from "./agentLoop";
import { api } from "./api";
import type { AgentChange, AgentStep, ChatMessage, Doc, StreamEvent } from "./types";

vi.mock("./api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./api")>();
  return { ...actual, api: { ...actual.api, streamChat: vi.fn() } };
});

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

/** The model's turns, in order: what it says in each and the tools it calls. */
function model(turns: StreamEvent[][]) {
  let round = 0;
  vi.mocked(api.streamChat).mockImplementation(async ({ onEvent }) => {
    for (const event of turns[round++] ?? []) onEvent(event);
    return { cancelled: false };
  });
}

const call = (id: string, name: string, args: Record<string, unknown>): StreamEvent => ({ type: "toolCall", id, name, arguments: JSON.stringify(args) });

describe("the Auto loop", () => {
  it("runs the tools the model calls and ties each step to the changes it made", async () => {
    model([
      [
        { type: "delta", text: "Tightening the proof." },
        call("c1", "read_document", {}),
        call("c2", "edit_block", { block: "B2", text: "*Proof.* Induct on $n$: the step adds $2n+1$." }),
        call("c3", "insert_block", { after: "B2", text: "**Remark.** The sums are the squares." }),
      ],
      [{ type: "delta", text: "Done." }],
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
    // A change made earlier in the reply, so the loop's changes don't start at the beginning.
    const changes: AgentChange[] = [{ kind: "header", before: { title: "Odd", lede: "" }, after: { title: "Odd sums", lede: "" } }];
    const steps: AgentStep[] = [];
    const history: ChatMessage[] = [];

    const ended = await agentLoop({
      model: { provider: "ollama", model: "m" },
      history,
      tools: [],
      env,
      handles: new Handles(start.blocks),
      steps,
      record: (made) => changes.push(...made) - made.length,
      leanChecks: [],
      mind: { reasoning: "", thought: 0 },
      maxRounds: 5,
      stopped: () => false,
      onRequest: () => {},
      onStream: () => {},
      onStep: () => {},
    });

    expect(ended).toEqual({ end: "done", said: "Done." });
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
});
