// Research sessions in words: for the conversation history of later turns, and the report the
// runtime writes itself when the session can't afford a synthesis (a budget ran out, the
// provider stopped), so findings are never left unreported.

import { ROLES } from "./roles";
import { STATUS_LABELS, STATUS_ORDER, type CouncilPosition, type CouncilSession, type Finding, type ResearchSession } from "./types";

/** An agent's name in a session, by id. */
export function namer(session: Pick<ResearchSession, "agents">): (id: string) => string {
  const names = new Map(session.agents.map((a) => [a.id, a.name]));
  return (id) => names.get(id) ?? "an agent";
}

const settled = (f: Finding) => f.status === "verified" || f.status === "established";

/** What a session did, for the model in later turns: the team, and where each finding stands. */
export function describeResearch(session: ResearchSession): string {
  if (!session.agents.length && !session.findings.length) return "";
  const team = session.agents
    .filter((a) => a.recruitedBy !== "runtime")
    .map((a) => `${a.name}${a.specialization ? ` (${a.specialization})` : ""}: ${a.objective}`)
    .join("; ");
  const lines = [`[In ${session.mode === "council" ? "Council" : "Seminar"} mode, a research team worked on this: ${team || "nobody was recruited"}.`];
  const byStatus = [...session.findings].sort((a, b) => STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status));
  for (const f of byStatus) {
    const statement = settled(f) || f.significant ? `: ${f.statement}` : "";
    lines.push(`${f.id} ${STATUS_LABELS[f.status].toLowerCase()} ${f.kind}, ${f.title}${statement}`);
  }
  if (session.stop && session.stop.kind !== "completed") lines.push(`It stopped early: ${session.stop.detail}`);
  if (session.undone) lines.push("The mathematician then undid its changes to the document.");
  return `${lines.join("\n")}]`;
}

function findingLine(f: Finding, names: (id: string) => string): string {
  return `- **${f.id}** ${f.title} (${STATUS_LABELS[f.status].toLowerCase()}, ${f.kind}, by ${names(f.by)}): ${f.statement}`;
}

/**
 * The report written without a model: every finding by standing, what is still open, and what
 * resuming would do. Plain, so it can't overstate anything.
 */
export function plainReport(session: ResearchSession): string {
  const names = namer(session);
  const parts: string[] = [];
  if (session.stop && session.stop.kind !== "completed") parts.push(`The session stopped before it could write its synthesis: ${session.stop.detail}`);
  const groups: [string, Finding[]][] = [
    ["Formally verified", session.findings.filter((f) => f.status === "verified")],
    ["Established informally (independently reviewed, not formally checked)", session.findings.filter((f) => f.status === "established")],
    ["Proposed or conjectured, not yet reviewed", session.findings.filter((f) => f.status === "proposed" || f.status === "conjectured")],
    ["Challenged", session.findings.filter((f) => f.status === "challenged")],
    ["Disproved", session.findings.filter((f) => f.status === "disproved")],
  ];
  for (const [title, list] of groups) if (list.length) parts.push(`**${title}**\n${list.map((f) => findingLine(f, names)).join("\n")}`);
  if (!session.findings.length) parts.push("No findings were recorded.");
  const open = session.agents.filter((a) => a.recruitedBy !== "runtime" && (a.state === "queued" || a.state === "waiting" || a.state === "suspended"));
  const questions = session.help.filter((h) => !h.answered);
  const next: string[] = [];
  for (const a of open) next.push(`- ${a.name} (${ROLES[a.role].name}): ${a.objective}`);
  for (const h of questions) next.push(`- ${names(h.by)} asked for: ${h.need}`);
  if (next.length) parts.push(`**Still open**\n${next.join("\n")}`);
  if (open.length) parts.push("Continue picks up where it stopped, without repeating what was done.");
  return parts.join("\n\n");
}

/** A Council member's position in a paragraph: its assessment, concerns and recommendations. */
export function describePosition(p: CouncilPosition): string {
  const concerns = p.concerns.length ? ` Concerns: ${p.concerns.join("; ")}.` : "";
  const recs = p.recommendations.map((r) => `${r.action}${r.role ? ` ${r.role}` : ""}${r.agent ? ` ${r.agent}` : ""}${r.finding ? ` ${r.finding}` : ""}${r.objective ? `: ${r.objective}` : ""}${r.requirement ? ` (requirement: ${r.requirement})` : ""} (${r.why})`);
  return `${p.assessment}${concerns}${recs.length ? ` Recommends: ${recs.join("; ")}.` : ""}`;
}

/** Each member's latest position in a sitting, by name. */
export function describePositions(council: CouncilSession, names: (id: string) => string): string {
  const latest = new Map<string, CouncilPosition>();
  for (const p of council.positions) latest.set(p.by, p);
  return [...latest.values()].map((p) => `${names(p.by)}: ${describePosition(p)}`).join("\n\n");
}
