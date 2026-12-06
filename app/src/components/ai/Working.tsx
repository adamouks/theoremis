// What the collaborator is doing while it works: a thinking orb beside a plain sentence, e.g.
// "Checking with Lean…". Each kind of work has its own orb (@yogesharc/thinking-orbs) — thinking
// is two orbiting dots, a search a sweeping beam, summing up a squeeze — drawn in the text's
// colour and held still under prefers-reduced-motion.

import type { ReactNode } from "react";
import { Orb, type OrbLook } from "@yogesharc/thinking-orbs";

export type WorkKind = "thinking" | "working" | "searching" | "checking" | "summing" | "waiting" | "convening";

const LOOKS: Record<WorkKind, OrbLook> = {
  thinking: { state: "reasoning" },
  working: { state: "working" },
  searching: { state: "searching" },
  checking: { state: "working", variant: "gyro" },
  summing: { state: "compacting", variant: "squeeze" },
  waiting: { state: "waiting" },
  convening: { state: "background", variant: "spiral" },
};

/** The orb for a tool the collaborator is running. */
export function toolWork(name: string): WorkKind {
  return name === "search_literature" ? "searching" : name === "check_lean" ? "checking" : "working";
}

/** A tool's orb on its own, in a timeline's node. */
export function StepOrb({ kind }: { kind: WorkKind }) {
  return <Orb {...LOOKS[kind]} size={16} className="working__orb" />;
}

export function Working({ kind = "working", children }: { kind?: WorkKind; children: ReactNode }) {
  return (
    <span className="working" role="status">
      <Orb {...LOOKS[kind]} size={18} className="working__orb" />
      <span className="working__text">{children}</span>
    </span>
  );
}
