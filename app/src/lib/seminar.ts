// Seminar replies from before research sessions: a chair convened up to four members, each
// with one objective, who worked on the document at the same time. Such replies are still shown
// and still inform later turns; new Seminar replies are research sessions (lib/research).

import type { SeminarRun } from "./types";

/** What a seminar did, in a line, for the conversation history of later turns. */
export function describeSeminar(run: SeminarRun): string {
  const lines = run.members.map((m) => {
    const did = m.steps.flatMap((s) => (s.kind === "tool" && !s.pending ? [s.label] : []));
    return `${m.role} (${m.objective})${did.length ? `: ${did.join("; ")}` : ""}`;
  });
  if (!lines.length) return "";
  return `[In Seminar mode you convened ${lines.join(" · ")}${run.undone ? ". The mathematician then undid all of it" : ""}.]`;
}
