// What a tool step made, shown on the rail beneath it, after assistant-ui's generative UI (MIT,
// see THIRD_PARTY_NOTICES.md): a block it wrote, as it reads (a graph in it drawn live, a drawing
// as a picture), Lean's verdict and errors, the papers a search found. A step with nothing to show keeps its label, and
// its details if it has any, as assistant-ui's tool fallback does.

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { checkDrawing } from "../../lib/drawing";
import { parseGraph } from "../../lib/graph/spec";
import type { AgentChange, AgentStep, LeanMessage, Paper, ToolView as View } from "../../lib/types";
import { ChevronDown } from "../Icons";
import { GraphContext, Markdown } from "../Markdown";
import { referenceKey, Source } from "./Sources";

type ToolStep = Extract<AgentStep, { kind: "tool" }>;

/** What a reply's tool steps are shown with: its changes, and what adding a paper takes. */
export interface ToolScope {
  changes: AgentChange[];
  undone: boolean;
  bibliography: string | undefined;
  onAddReference: (paper: Paper) => Promise<string>;
}

export const ToolContext = createContext<ToolScope | null>(null);

/** Errors and warnings shown before "and N more". */
const SHOWN_MESSAGES = 3;
/** Papers shown before "Show N more". */
const SHOWN_PAPERS = 3;

export function ToolView({ step }: { step: ToolStep }) {
  const scope = useContext(ToolContext);
  if (step.pending || !scope) return null;
  const view = step.view;
  if (view?.kind === "lean") return <LeanView view={view} />;
  if (view?.kind === "papers") return view.papers.length ? <PapersView papers={view.papers} scope={scope} /> : null;
  if (view?.kind === "graph") return step.ok ? null : <GraphErrors view={view} />;
  if (view?.kind === "drawing") return step.ok ? null : <DrawingErrors code={view.code} />;
  const [from, count] = step.changed ?? [0, 0];
  const change = count === 1 ? scope.changes[from] : undefined;
  if (change?.kind === "header") {
    // A new title is in the step's label; a new summary is worth reading.
    return change.after.lede && change.after.lede !== change.before.lede ? <BlockView after={change.after.lede} /> : null;
  }
  if (change?.kind !== "block") return null;
  const before = change.before?.source;
  const after = change.after?.source;
  // A status set on a block leaves its text as it was.
  if (before === after) return null;
  return <BlockView before={before} after={after} />;
}

/** Graphs in a step's preview are read-only, with their expressions folded away. */
const PREVIEW_GRAPHS = { editable: false, compact: true, folded: true };

/** A block that is only a graph or a drawing, which is shown in its own frame. */
const onlyFigure = (text: string | undefined) => !!text && /^```(graph(3d)?|svg)\n[\s\S]*\n```$/.test(text.trim());

/** A block as the step left it: rewritten (with the old text a click away), added or removed. */
function BlockView({ before, after }: { before?: string; after?: string }) {
  const [compare, setCompare] = useState(false);
  const removed = after === undefined;
  const figure = onlyFigure(after ?? before) && !compare;
  return (
    <div className={`tool-view tool-block${removed ? " is-removed" : ""}${figure ? " is-figure" : ""}`}>
      {compare && before !== undefined && (
        <div className="tool-block__old">
          <span className="tool-block__label">Before</span>
          <Clamp text={before} />
        </div>
      )}
      <div className="tool-block__text">
        {compare && <span className="tool-block__label">After</span>}
        <Clamp text={after ?? before ?? ""} />
      </div>
      {before !== undefined && !removed && (
        <div className="tool-view__foot">
          <button type="button" className="agent-step__more" aria-expanded={compare} onClick={() => setCompare((c) => !c)}>
            {compare ? "Hide the old text" : "Compare with the old text"}
            <ChevronDown size={9} />
          </button>
        </div>
      )}
    </div>
  );
}

/**
 * Long text cut to a few lines, with a way to read the rest. A graph or drawing is never cut:
 * half a picture is no use.
 */
function Clamp({ text }: { text: string }) {
  const figure = /```(graph|svg)/.test(text);
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  const [long, setLong] = useState(false);
  const [all, setAll] = useState(false);

  // Measured as it renders and again as it settles (fonts, mathematics, pictures).
  useEffect(() => {
    const box = outer.current;
    const content = inner.current;
    if (figure || all || !box || !content) return;
    const measure = () => setLong(box.scrollHeight > box.clientHeight + 2);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(content);
    return () => observer.disconnect();
  }, [figure, all, text]);

  return (
    <>
      <div ref={outer} className={`tool-clamp${figure || all ? "" : " is-clamped"}${long && !all ? " is-long" : ""}`}>
        <div ref={inner}>
          <GraphContext.Provider value={PREVIEW_GRAPHS}>
            <Markdown text={text} variant="diff" />
          </GraphContext.Provider>
        </div>
      </div>
      {long && (
        <button type="button" className="tool-clamp__more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show less" : "Show all"}
        </button>
      )}
    </>
  );
}

function where(m: LeanMessage) {
  return `${m.line}:${m.column + 1}`;
}

/** What Lean said of a file: the theorems it proved, or its first errors. */
function LeanView({ view }: { view: Extract<View, { kind: "lean" }> }) {
  const { check } = view;
  const problems = check.messages.filter((m) => m.severity !== "information");
  const extra = [...new Set(check.theorems.flatMap((t) => t.extraAxioms))].filter((a) => a !== "sorryAx");
  return (
    <div className={`tool-view tool-lean tool-lean--${check.outcome}`}>
      {check.outcome === "proved" && check.theorems.length > 0 && (
        <p className="tool-lean__verdict">
          {check.theorems.map((t, i) => (
            <span key={t.name}>
              {i > 0 && ", "}
              <code>{t.name}</code>
            </span>
          ))}{" "}
          {check.theorems.length === 1 ? "is" : "are"} proved from Mathlib’s standard axioms{extra.length > 0 && <>, plus {extra.join(", ")}</>}.
        </p>
      )}
      {check.outcome === "incomplete" && problems.length === 0 && <p className="tool-lean__verdict">It compiles, but part of it rests on sorry.</p>}
      {check.outcome !== "proved" && problems.length > 0 && (
        <ul className="lean-check__messages tool-lean__messages">
          {problems.slice(0, SHOWN_MESSAGES).map((m, i) => (
            <li key={i} className={`lean-msg lean-msg--${m.severity}`}>
              <span className="lean-msg__where">{where(m)}</span>
              <pre>{m.text}</pre>
            </li>
          ))}
          {problems.length > SHOWN_MESSAGES && <li className="lean-check__more">and {problems.length - SHOWN_MESSAGES} more</li>}
        </ul>
      )}
      <Code label="the Lean file" code={view.code} meta={`${check.seconds.toFixed(1)} s`} />
    </div>
  );
}

/** What is wrong with graph code the collaborator checked. */
function GraphErrors({ view }: { view: Extract<View, { kind: "graph" }> }) {
  const errors = parseGraph(view.code, view.dim).items.flatMap((item) => (item.kind === "error" ? [item] : []));
  return (
    <div className="tool-view tool-lean tool-lean--failed">
      {errors.length > 0 && (
        <ul className="lean-check__messages tool-lean__messages">
          {errors.slice(0, SHOWN_MESSAGES).map((e, i) => (
            <li key={i} className="lean-msg lean-msg--error">
              <span className="lean-msg__where">Line {e.line + 1}</span>
              <pre>
                {e.message}
                {e.missing.length > 0 && ` (define ${e.missing.join(", ")})`}
              </pre>
            </li>
          ))}
          {errors.length > SHOWN_MESSAGES && <li className="lean-check__more">and {errors.length - SHOWN_MESSAGES} more</li>}
        </ul>
      )}
      <Code label="the graph’s code" code={view.code} />
    </div>
  );
}

/** What is wrong with a drawing the collaborator checked. */
function DrawingErrors({ code }: { code: string }) {
  const problems = checkDrawing(code).problems;
  return (
    <div className="tool-view tool-lean tool-lean--failed">
      {problems.length > 0 && (
        <ul className="lean-check__messages tool-lean__messages">
          {problems.slice(0, SHOWN_MESSAGES).map((p, i) => (
            <li key={i} className="lean-msg lean-msg--error">
              <span className="lean-msg__where">Line {p.line}</span>
              <pre>{p.message}</pre>
            </li>
          ))}
          {problems.length > SHOWN_MESSAGES && <li className="lean-check__more">and {problems.length - SHOWN_MESSAGES} more</li>}
        </ul>
      )}
      <Code label="the drawing’s code" code={code} />
    </div>
  );
}

/** Code a step ran, a click away. */
function Code({ label, code, meta }: { label: string; code: string; meta?: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className="tool-view__foot">
        <button type="button" className="agent-step__more" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
          {open ? `Hide ${label}` : `Show ${label}`}
          <ChevronDown size={9} />
        </button>
        {meta && <span className="tool-view__meta">{meta}</span>}
      </div>
      {open && (
        <pre className="tool-view__code" tabIndex={0}>
          {code}
        </pre>
      )}
    </>
  );
}

/** Papers a search found, each a click from its page or from the references. */
function PapersView({ papers, scope }: { papers: Paper[]; scope: ToolScope }) {
  const [all, setAll] = useState(false);
  const shown = all ? papers : papers.slice(0, SHOWN_PAPERS);
  return (
    <div className="tool-papers">
      <ol className="sources__list">
        {shown.map((paper, i) => (
          <Source key={paper.id} n={i + 1} paper={paper} present={referenceKey(scope.bibliography, paper)} onAdd={scope.onAddReference} compact />
        ))}
      </ol>
      {papers.length > SHOWN_PAPERS && (
        <button type="button" className="tool-clamp__more" aria-expanded={all} onClick={() => setAll((a) => !a)}>
          {all ? "Show fewer" : `Show ${papers.length - SHOWN_PAPERS} more`}
        </button>
      )}
    </div>
  );
}
