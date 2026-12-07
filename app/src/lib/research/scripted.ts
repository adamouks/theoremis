// A provider that follows a script, for tests and for benchmarks run without a model: it answers
// the Chair, the Council, each specialist and the synthesis as written, according to who is
// asking (read from the request, as a provider would see it) and how far that agent has got.
// It reports token counts the way a provider does, unless told not to, and can fail on cue.

import type { Transport } from "../inference";
import type { ChatMessage, StreamEvent } from "../types";

export interface ScriptedCall {
  name: string;
  args: Record<string, unknown>;
}

/**
 * One turn of an agent: what it says and the tools it calls. With `fail`, the provider reports
 * that error instead, `failTimes` times (every time if unset) before the turn goes through; with
 * `sticky`, the provider then refuses everything after it too, as when an allowance runs out.
 */
export interface ScriptedTurn {
  say?: string;
  calls?: ScriptedCall[];
  fail?: string;
  failTimes?: number;
  sticky?: boolean;
}

export interface AgentScript {
  /** Its turns, by round. After the last it answers `report` and stops calling tools. */
  turns?: ScriptedTurn[];
  report?: string;
}

export interface Script {
  /** The Chair's plan_research arguments. */
  plan?: Record<string, unknown>;
  /** The Chair's steer_research arguments, one per time it is asked; past the end it continues as planned. */
  steer?: (Record<string, unknown> | null)[];
  /** Each Council member's advise arguments, by its role's name ("Chief Verifier"). */
  advise?: Record<string, Record<string, unknown>>;
  /** Tools a Council member calls alongside its advice, such as a ruling on an objection. */
  councilCalls?: Record<string, ScriptedCall[]>;
  /** Specialists' scripts, by agent name ("Prover 2"), else by role name ("Prover"). */
  agents?: Record<string, AgentScript>;
  /** The reply, or how to write it from what the Synthesizer is shown. */
  synthesis?: string | ((request: ScriptedRequest) => string);
  /** Whether replies carry the provider's token counts (default true). */
  reportUsage?: boolean;
  /** How long each reply takes, in milliseconds (default 1). */
  latency?: number;
}

export interface ScriptedRequest {
  who: string;
  kind: "plan" | "steer" | "council" | "agent" | "synthesis";
  round: number;
  messages: ChatMessage[];
  tools: string[];
  model: string;
}

/** Who is asking, from the request as the provider receives it. */
function whoIsAsking(messages: ChatMessage[], tools: string[]): Pick<ScriptedRequest, "who" | "kind"> {
  const system = String(messages.find((m) => m.role === "system")?.content ?? "");
  if (tools.includes("plan_research")) return { who: "Chair", kind: "plan" };
  if (tools.includes("steer_research")) return { who: "Chair", kind: "steer" };
  if (tools.includes("advise")) return { who: /You are the ([^.]+)\./.exec(system)?.[1] ?? "Council", kind: "council" };
  if (!tools.length) return { who: "Synthesizer", kind: "synthesis" };
  const agent = /You are ([^,]+), the team's ([^.,]+)/.exec(system);
  if (agent) return { who: agent[1], kind: "agent" };
  return { who: "Generalist", kind: "agent" };
}

const roleOfName = (name: string) => name.replace(/\s+\d+$/, "");

export function scriptedTransport(script: Script): Transport & { requests: ScriptedRequest[]; most: () => number } {
  const requests: ScriptedRequest[] = [];
  const failures = new Map<string, number>();
  let down: string | undefined;
  let steers = 0;
  let active = 0;
  let most = 0;
  const latency = script.latency ?? 1;
  return {
    requests,
    most: () => most,
    async stream({ messages, tools, onEvent, model }) {
      const names = (tools ?? []).map((t) => t.name);
      const { who, kind } = whoIsAsking(messages, names);
      const round = messages.filter((m) => m.role === "assistant").length;
      const request: ScriptedRequest = { who, kind, round, messages: messages.map((m) => ({ ...m })), tools: names, model };
      requests.push(request);
      active += 1;
      most = Math.max(most, active);
      try {
        await new Promise((r) => setTimeout(r, latency));
        if (down) throw new Error(down);
        const emit = (event: StreamEvent) => onEvent(event);
        let said = "";
        const say = (text: string) => {
          said += text;
          emit({ type: "delta", text });
        };
        const call = (name: string, args: Record<string, unknown>) => {
          said += name + JSON.stringify(args);
          emit({ type: "toolCall", id: `${who}-${round}-${name}-${requests.length}`, name, arguments: JSON.stringify(args) });
        };
        switch (kind) {
          case "plan":
            if (script.plan) call("plan_research", script.plan);
            else say("I'm not sure.");
            break;
          case "steer": {
            const args = script.steer?.[steers++];
            if (args) call("steer_research", args);
            else call("steer_research", { actions: [{ action: "continue", why: "As planned." }] });
            break;
          }
          case "council":
            if (round === 0) {
              for (const c of script.councilCalls?.[who] ?? []) call(c.name, c.args);
              call("advise", script.advise?.[who] ?? { assessment: `${who}: proceed.`, concerns: [], recommendations: [] });
            } else say("Noted.");
            break;
          case "synthesis":
            say((typeof script.synthesis === "function" ? script.synthesis(request) : script.synthesis) ?? "The team's findings are listed above.");
            break;
          case "agent": {
            const s = script.agents?.[who] ?? script.agents?.[roleOfName(who)];
            const turn = s?.turns?.[round];
            if (turn?.fail) {
              const key = `${who}:${round}`;
              const failed = failures.get(key) ?? 0;
              if (failed < (turn.failTimes ?? Infinity)) {
                failures.set(key, failed + 1);
                if (turn.sticky) down = turn.fail;
                throw new Error(turn.fail);
              }
            }
            if (turn) {
              if (turn.say) say(turn.say);
              for (const c of turn.calls ?? []) call(c.name, c.args);
            } else say(s?.report ?? `${who}: done.`);
            break;
          }
        }
        if (script.reportUsage !== false) {
          const input = Math.ceil(messages.reduce((n, m) => n + String(m.content ?? "").length, 0) / 4);
          emit({ type: "usage", inputTokens: input, outputTokens: Math.ceil(said.length / 4) + 1 });
        }
        return { cancelled: false };
      } finally {
        active -= 1;
      }
    },
  };
}
