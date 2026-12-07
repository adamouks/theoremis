import { describePapers, describeRun, documentForAgent, type Handles } from "./agent";
import { describeSeminar } from "./seminar";
import { documentAsText } from "./doc";
import { abbreviateDrawings } from "./drawing";
import { effortGuidance } from "./effort";
import { notationForPrompt } from "./notation";
import { describeResearch } from "./research/describe";
import { ROLES } from "./research/roles";
import type { Attachment, ChatMessage, Doc, Literature, Mode, Paper, Thread, ThreadMessage } from "./types";

export const MODE_LABELS: Record<Mode, string> = {
  ask: "Ask",
  explore: "Explore",
  gaps: "Find gaps",
  challenge: "Challenge",
  formalize: "Formalize",
  literature: "Is it known?",
};

/** What each action asks for when the composer is empty. */
export const DEFAULT_REQUESTS: Record<Mode, string> = {
  ask: "",
  explore: "Explore this.",
  gaps: "Is this fully justified as written?",
  challenge: "Challenge this.",
  formalize: "Formalize this in Lean 4.",
  literature: "Is this known?",
};

const MODE_INSTRUCTIONS: Record<Mode, string> = {
  ask: "",
  literature:
    "Find out whether the selected result, or one close to it, is already known. Literature search results are given below; in Auto mode, search with search_literature instead, and add what you cite with add_reference. Say which results are the same statement, a stronger or more general one, a special case, or only related, and cite them by their number in brackets, e.g. [2], naming the paper. Read the titles and abstracts: a search result is not evidence until its content matches. Never invent a reference; a paper you are sure of from memory may be named, saying it wasn't among the results. If the results don't settle it, say so plainly and suggest where to look next (MathSciNet, zbMATH, a specialist, the terms to search).",
  explore:
    "Explore the selected statement: test small cases, look for patterns, related known results and generalizations. Label numerical checks as evidence, not proof.",
  gaps:
    "Check the selected argument step by step. For each gap or error, give a short title, a severity in bold (**CRITICAL**, **MAJOR** or **MINOR**) and an explanation. If the argument is sound, say so and point out any step left implicit. If a step should be rewritten, end with a \"Proposed revision\" section.",
  challenge:
    "Challenge the selected claim or step. Look for counterexamples, hidden assumptions and edge cases, and argue the other side as strongly as you honestly can.",
  formalize:
    "Formalize the selected statement in Lean 4 with Mathlib. Write one complete file in a single ```lean code block: start with `import Mathlib`, state it as a named `theorem`, and prove it, using `sorry` only for steps you cannot prove and saying which. Use current Mathlib names. Don't use #eval, macros, new syntax or IO; Theoremis refuses to run files that do. The person can check the file with Lean and Mathlib from the reply, and may send back Lean's errors for you to fix; until then it is unchecked. After the code, say briefly what you could not formalize.",
};

/** Who the Generalist is: the first line of its instructions, and its role's in the registry. */
export const IDENTITY = ROLES.generalist.instructions;

/** How replies are written in Theoremis: notation, references, revisions, graphs and drawings. */
export const HOUSE_RULES = `- Be rigorous and concise. Write math in LaTeX: $…$ inline, $$…$$ on their own lines for display.
- Refer to the document's equations by their numbers, e.g. (2).
- Nothing you say is checked. Never call something verified or proved unless you give the argument, and say what you did not check.
- To rewrite the selected passage, end with a section headed "### Proposed revision" containing exactly its replacement, in the document's Markdown + LaTeX.
- To suggest new material instead (a remark, a lemma, an alternative proof), end with a section headed "### Proposed addition" containing exactly the text to add.
- Put nothing after those sections, and include at most one of each.
- A graph is for what equations define: functions, curves, regions, surfaces. To show one, write a \`\`\`graph block (or \`\`\`graph3d for space); Theoremis draws it, with sliders, in the reply and in the document. One expression per line, in LaTeX or plain notation:
  - \`y = a\\sin(bx)\` a curve, with sliders for a and b; \`a = 1 [0, 3]\` a slider with its range; \`f(x) = x^2 - 2\` a function usable on other lines.
  - \`x^2 + y^2 = 4\` implicit; \`y < f(x)\` a region; \`r = 1 + \\cos\\theta\` polar; \`(\\cos t, \\sin 2t) [0, 2\\pi]\` parametric; \`(1, 2), (3, 4) ; label=P\` points.
  - Options after semicolons: \`; color=#e64980 ; dashed ; label=name\`. \`view x=[-5, 5] y=[-3, 3]\` sets the window.
  - In graph3d: \`z = \\sin x \\cos y\`, \`x^2 + y^2 + z^2 = 4\`, curves \`(\\cos t, \\sin t, t/4) [0, 4\\pi]\`, surfaces \`((2+\\cos v)\\cos u, (2+\\cos v)\\sin u, \\sin v) [0, 2\\pi, 0, 2\\pi]\`, points \`(1, 1, 1)\`, \`; opacity=0.5\`, \`view x=[…] y=[…] z=[…]\`.
- Anything else is a drawing: a packing or tiling, a geometric construction, a configuration of points, a graph of vertices and edges, a diagram of sets or maps, a lattice path, a picture behind an analogy. Write a \`\`\`svg block holding one <svg> element; Theoremis shows it as a picture, on white, in the reply and in the document, and exports it with the paper.
  - Give it a viewBox, such as \`viewBox="0 0 400 300"\`, in the proportions it needs, with everything inside it, labels included, and a <title> saying what it shows.
  - Work out every coordinate from the mathematics, so what it shows is true: squares that touch share an edge, a tangent meets its circle at one point, equal lengths are equal.
  - Draw in black and greys, with at most two muted colours to tell parts apart, strokes 1.5 to 2 units wide, and labels in <text font-family="serif"> clear of the lines. LaTeX isn't read in a drawing: write labels in Unicode (α, ≤, √2, x², x₁).
  - Write well-formed XML: “&” and “<” in text as &amp; and &lt;, no HTML entities such as &nbsp;. Put arrowheads in <defs> as a <marker>.
  - Nothing outside a drawing loads and nothing in it runs: no scripts, event handlers, links, external images or fonts, or foreignObject. Keep it under about 4000 characters.
- Files the mathematician attaches come with their text, and images of pages or photos when the model can see them. Read figures and handwriting carefully, and say where they are unclear.`;

const COLLABORATOR = `${IDENTITY}\n\n${HOUSE_RULES}`;

const MAX_DOCUMENT_CHARS = 12000;

function describeAttachment(a: Attachment, shown: number): string {
  const what = a.kind === "pdf" ? `PDF, ${a.pages} ${a.pages === 1 ? "page" : "pages"}` : a.kind === "image" ? "image" : "file";
  let seen = "";
  if (shown && a.kind === "image") seen = ", shown below";
  else if (shown === 1) seen = ", page 1 shown as an image";
  else if (shown > 1) seen = `, pages 1–${shown} shown as images`;
  const blind = a.kind === "image" && !shown ? "\n\n[The image wasn't sent: this model can't see images.]" : "";
  return `Attached: ${a.name} (${what}${seen})${a.text ? `\n\n${a.text}` : blind}`;
}

export function describeTurn(message: ThreadMessage, shown: (a: Attachment) => number): string {
  const parts: string[] = [];
  const instruction = MODE_INSTRUCTIONS[message.mode];
  if (instruction) parts.push(`[${MODE_LABELS[message.mode]}] ${instruction}`);
  if (message.context) parts.push(`Selection — ${message.context.label}:\n${message.context.text.trim()}`);
  for (const a of message.attachments ?? []) parts.push(describeAttachment(a, shown(a)));
  if (message.content.trim()) parts.push(message.content.trim());
  return parts.join("\n\n");
}

/** Images shown to the model across a thread; older ones are left out first. */
const MAX_IMAGES = 12;

/** The attached images a thread would send, newest last, as file names. */
export function threadImages(thread: Thread): string[] {
  const names = thread.messages.filter((m) => m.role === "user" && !m.error).flatMap((m) => (m.attachments ?? []).flatMap((a) => a.images));
  return names.slice(-MAX_IMAGES);
}

/** What an assistant turn did besides what it said: its tools, its seminar or research session, its sources. */
function actionsOf(m: ThreadMessage): string {
  if (m.agent) return describeRun(m.agent);
  if (m.research) return describeResearch(m.research);
  if (m.seminar) return describeSeminar(m.seminar);
  return m.literature?.papers.length ? describeSources(m.literature.papers) : "";
}

/** The conversation so far, as the model sees it. */
export function history(thread: Thread, images: Map<string, string>): ChatMessage[] {
  return thread.messages
    .filter((m) => (m.role === "user" ? !m.error : m.content.trim() || actionsOf(m)))
    .map((m) => {
      if (m.role !== "user") {
        const actions = actionsOf(m);
        return { role: m.role, content: [m.content.trim(), actions].filter(Boolean).join("\n\n") };
      }
      const sent = (m.attachments ?? []).flatMap((a) => a.images).filter((name) => images.has(name));
      const shown = (a: Attachment) => {
        let n = 0;
        while (n < a.images.length && images.has(a.images[n])) n++;
        return n;
      };
      return { role: m.role, content: describeTurn(m, shown), ...(sent.length ? { images: sent.map((name) => images.get(name)!) } : {}) };
    });
}

/** The papers an "Is it known?" reply was given, for later turns that refer to them by number. */
function describeSources(papers: Paper[]): string {
  return `[The search results you were given: ${papers.map((p, i) => `[${i + 1}] ${p.title} (${p.source === "arXiv" ? `arXiv:${p.id}` : `DOI ${p.id}`})`).join("; ")}.]`;
}

/** The search results for an "Is it known?" reply, after the question. */
function literatureNote(literature: Literature): string {
  const queries = literature.queries.map((q) => `“${q}”`).join(", ");
  if (literature.status === "failed") return `[The literature search couldn't run: ${literature.error ?? "no connection"}. Answer from what you know, and say the search didn't run.]`;
  const gaps = literature.unavailable?.length ? ` ${literature.unavailable.join(" and ")} didn't answer, so the results may be incomplete.` : "";
  if (!literature.papers.length) return `[A search of arXiv and Crossref for ${queries} found nothing.${gaps}]`;
  return `[Search results from arXiv and Crossref for ${queries}.${gaps}]\n${describePapers(literature.papers)}`;
}

const QUERIES = `You turn a mathematician's question about a result into literature searches. Reply with one or two search queries, one per line, each 3 to 8 keywords: the standard names of the objects, properties and theorems involved, as a paper's title or abstract would use them. No LaTeX, quotes, numbering, operators or other text.`;

/** The request for the searches behind an "Is it known?" reply. */
export function buildQueryMessages(doc: Doc, thread: Thread): ChatMessage[] {
  const asked = [...thread.messages].reverse().find((m) => m.role === "user");
  const question = asked ? describeTurn({ ...asked, mode: "ask", attachments: [] }, () => 0) : "";
  return [
    { role: "system", content: `${QUERIES}\n\nThe document is titled “${doc.title || "Untitled"}”.` },
    { role: "user", content: question || "Is this known?" },
  ];
}

/** The queries in the model's answer to `buildQueryMessages`. */
export function readQueries(text: string): string[] {
  return text
    .split("\n")
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/["“”]/g, "").trim())
    .filter((line) => line.length >= 3 && line.length <= 120)
    .slice(0, 2);
}

/**
 * The instructions for a reply beside Theoremis's own: what its effort asks for, then the
 * mathematician's, which come last so they can overrule it.
 */
export function instructionsFor(userPrompt: string, effort: string | undefined): string {
  return [effortGuidance(effort), userPrompt.trim()].filter(Boolean).join("\n\n");
}

/** Where the model can read a drawing that the document it was given cuts short. */
export const WHOLE = {
  selected: "selecting it shows it whole",
  tools: "read_document shows it whole",
  omitted: "omitted here",
};

/** The document for a prompt: long drawings cut short (`whole` says where to read them), and the whole capped. */
export function capped(document: string, whole: string): string {
  const brief = abbreviateDrawings(document, whole);
  return brief.length > MAX_DOCUMENT_CHARS ? `${brief.slice(0, MAX_DOCUMENT_CHARS)}\n\n[… the rest of the document is omitted]` : brief;
}

/**
 * The full request for the next reply in `thread`: instructions, the document, then the thread.
 * `images` holds the attached images as data URLs, by file name; leave it empty for models
 * that can't see.
 */
export function buildMessages(doc: Doc, thread: Thread, userPrompt: string, images: Map<string, string> = new Map(), literature?: Literature): ChatMessage[] {
  const system = [COLLABORATOR, userPrompt.trim(), `The document, with its current statuses:\n\n${capped(documentAsText(doc), WHOLE.selected)}${notationForPrompt(doc)}`]
    .filter(Boolean)
    .join("\n\n");
  const turns = history(thread, images);
  const last = turns[turns.length - 1];
  if (literature && last?.role === "user") turns[turns.length - 1] = { ...last, content: `${last.content}\n\n${literatureNote(literature)}` };
  return [{ role: "system", content: system }, ...turns];
}

const AUTO = `You are in Auto mode. Instead of proposing changes, you make them yourself with your tools, and every change is recorded so the mathematician can undo it.
- The document below is as it was when you began; blocks are named by handle, e.g. B3. Call read_document to see it after your changes.
- Do what was asked in as many steps as it takes, then stop and reply with a short summary: what you changed (by label), what Lean checked, and what is still unverified or uncertain.
- Statuses: you may set open, tested (numerical evidence only) or draft. Adopted and proved are the mathematician's judgments. A statement becomes verified only when check_lean accepts a proof with \`block\` given, and only if the theorem states exactly what the block claims: never weaken a statement to get it accepted.
- To formalize, write a complete file, check it, read Lean's errors, fix them and check again, until Lean accepts it or you are stuck. Put the final file in your reply in a \`\`\`lean block, and say what you couldn't formalize.
- Keep the mathematician's notation and voice. Don't delete or rewrite material you weren't asked to touch. One block per paragraph, statement or proof.
- Check graph code with check_graph, and a drawing with check_drawing, before putting it in the document.
- Don't write "Proposed revision" or "Proposed addition" sections in Auto mode: make the change instead.`;

/** The request for a reply in Auto mode: the same conversation, the document with block handles, and the tools' rules. */
export function buildAgentMessages(doc: Doc, thread: Thread, userPrompt: string, handles: Handles, images: Map<string, string> = new Map()): ChatMessage[] {
  const system = [COLLABORATOR, AUTO, userPrompt.trim(), `The document:\n\n${capped(documentForAgent(doc, handles), WHOLE.tools)}${notationForPrompt(doc)}`]
    .filter(Boolean)
    .join("\n\n");
  return [{ role: "system", content: system }, ...history(thread, images)];
}

/**
 * The latest request in `thread` as one text, for research agents, who work from the request
 * rather than the whole conversation, and the images that go with it. The mathematician's
 * standing instructions come last, as everywhere.
 */
export function latestRequest(thread: Thread, images: Map<string, string>, userPrompt: string): { text: string; images: string[] } {
  const asked = [...thread.messages].reverse().find((m) => m.role === "user" && !m.error);
  if (!asked) return { text: userPrompt.trim(), images: [] };
  const sent = (asked.attachments ?? []).flatMap((a) => a.images).filter((name) => images.has(name));
  const shown = (a: Attachment) => {
    let n = 0;
    while (n < a.images.length && images.has(a.images[n])) n++;
    return n;
  };
  const standing = userPrompt.trim() ? `\n\nThe mathematician's standing instructions:\n${userPrompt.trim()}` : "";
  return { text: `${describeTurn(asked, shown)}${standing}`, images: sent.map((name) => images.get(name)!) };
}
