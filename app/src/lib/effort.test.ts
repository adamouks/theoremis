import { describe, expect, it } from "vitest";
import { effortGuidance, effortLabel, effortNote, resolveEffort, roundsFor } from "./effort";
import { buildMessages, instructionsFor } from "./prompts";
import type { Doc, ModelInfo, Thread } from "./types";

const model = (efforts: string[], defaultEffort: string | null = null): ModelInfo => ({
  provider: "chatgpt",
  id: "gpt-6",
  name: null,
  detail: null,
  vision: true,
  tools: true,
  efforts: efforts.map((id) => ({ id, description: null })),
  defaultEffort,
});

describe("efforts", () => {
  it("keeps a choice the model still offers", () => {
    expect(resolveEffort(model(["low", "medium", "high"], "medium"), "high")).toBe("high");
  });

  it("falls back to the default, then the middle", () => {
    expect(resolveEffort(model(["low", "medium", "high"], "low"), "xhigh")).toBe("low");
    expect(resolveEffort(model(["low", "medium", "high", "xhigh"]), undefined)).toBe("medium");
    expect(resolveEffort(model(["none", "think"]), undefined)).toBe("none");
  });

  it("asks for nothing when there is no choice", () => {
    expect(resolveEffort(model([]), "high")).toBeUndefined();
    expect(resolveEffort(undefined, "high")).toBeUndefined();
  });

  it("names efforts for people", () => {
    expect(effortLabel("none")).toBe("Instant");
    expect(effortLabel("xhigh")).toBe("Max");
    expect(effortLabel("turbo")).toBe("Turbo");
    expect(effortNote({ id: "high", description: "Provider says" })).toBe("Provider says");
    expect(effortNote({ id: "high", description: null })).toContain("hard problems");
  });

  it("asks for more than longer reasoning at the harder efforts", () => {
    for (const quick of ["none", "minimal", "low"]) expect(effortGuidance(quick)).toContain("quick answer");
    for (const usual of ["medium", "think", undefined]) expect(effortGuidance(usual)).toBe("");
    expect(effortGuidance("high")).toContain("Check each step you rely on");
    // Max overrules the instructions' "concise".
    expect(effortGuidance("xhigh")).toContain("being complete and right comes before being concise");
  });

  it("gives Auto replies and seminar members more rounds at the harder efforts", () => {
    expect([undefined, "low", "medium", "high", "xhigh"].map((e) => roundsFor(24, e))).toEqual([24, 24, 24, 36, 60]);
    expect(roundsFor(12, "xhigh")).toBe(30);
  });

  it("puts the effort's instructions before the mathematician's, which can overrule them", () => {
    expect(instructionsFor("  Use British spelling.  ", "high")).toBe(`${effortGuidance("high")}\n\nUse British spelling.`);
    expect(instructionsFor("", "medium")).toBe("");
    const doc: Doc = { id: "d", projectId: "p", title: "T", lede: "", blocks: [], threads: [], revision: 1, createdAt: 0, updatedAt: 0, status: "open", pending: 0 };
    const thread: Thread = { id: "t", title: "t", createdAt: 0, updatedAt: 0, messages: [{ id: "u", role: "user", content: "Prove it.", mode: "ask", createdAt: 0 }] };
    const system = (effort: string) => buildMessages(doc, thread, instructionsFor("", effort))[0].content;
    expect(system("xhigh")).toContain("Effort: maximum.");
    expect(system("medium")).not.toContain("Effort:");
  });
});
