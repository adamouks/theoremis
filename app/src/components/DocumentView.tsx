import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { documentAsText, type NumberedBlock } from "../lib/doc";
import type { CitedReference } from "../lib/notation";
import { MODE_LABELS } from "../lib/prompts";
import { newId, timeAgo } from "../lib/text";
import type { Block, Doc, Mode, Status } from "../lib/types";
import type { ChangeKind, SaveState } from "../lib/useWorkspace";
import { AutoTextarea } from "./AutoTextarea";
import { BlockView, type MarginNote, type Pin } from "./Block";
import { ExitFocus, Focus, GraphIcon, More, Plus } from "./Icons";
import { Markdown } from "./Markdown";
import { Button } from "./ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuTrigger } from "./ui/dropdown-menu";
import { Segmented } from "./ui/segmented";
import { Tip } from "./ui/tooltip";

interface Props {
  doc: Doc;
  numbered: NumberedBlock[];
  projectName: string;
  displayName: string;
  saveState: SaveState;
  texMode: boolean;
  focus: boolean;
  /** Leave room for macOS window controls when the sidebar is hidden. */
  insetForWindowControls: boolean;
  selectedBlockId: string | null;
  /** Scroll to a block (and optionally start editing it); a new nonce repeats the request. */
  reveal: { blockId: string; edit: boolean; nonce: number } | null;
  pins: Map<string, Pin>;
  margins: Map<string, MarginNote>;
  shortcut: (keys: string) => string;
  updateDoc: (fn: (doc: Doc) => Doc, kind?: ChangeKind) => void;
  onTexMode: (tex: boolean) => void;
  onToggleFocus: () => void;
  onDelete: () => void;
  /** Saves the document as LaTeX, and opens the print dialog (which can save a PDF). */
  onExport: () => void;
  onPrint: () => void;
  /** Opens the document's macros and references. */
  onEditNotation: () => void;
  /** Opens its earlier versions. */
  onShowHistory: () => void;
  /** Saves a copy as a .theoremis file to send a co-author. */
  onShare: () => void;
  /** The references the document cites, listed at its end. */
  references: CitedReference[];
  onAsk: (blockId: string, mode: Mode) => void;
  onAcceptSuggestion: (blockId: string) => void;
  onRejectSuggestion: (blockId: string) => void;
  /** Opens the imported original at a page; set when the document has one. */
  onShowPage?: (page: number) => void;
  /** Shown under the header, e.g. an import's progress. */
  banner?: ReactNode;
}

const TOOLBAR_MODES: Mode[] = ["explore", "gaps", "challenge", "formalize", "literature"];

export function DocumentView({
  doc,
  numbered,
  projectName,
  displayName,
  saveState,
  texMode,
  focus,
  insetForWindowControls,
  selectedBlockId,
  reveal,
  pins,
  margins,
  shortcut,
  updateDoc,
  onTexMode,
  onToggleFocus,
  onDelete,
  onExport,
  onPrint,
  onEditNotation,
  onShowHistory,
  onShare,
  references,
  onAsk,
  onAcceptSuggestion,
  onRejectSuggestion,
  onShowPage,
  banner,
}: Props) {
  const [editing, setEditing] = useState<string | null>(null);
  const [editingLede, setEditingLede] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [toolbar, setToolbar] = useState<{ x: number; y: number; blockId: string } | null>(null);
  const [, setTick] = useState(0);
  const page = useRef<HTMLDivElement>(null);
  const scroller = useRef<HTMLDivElement>(null);

  // Keep "Edited 2 min ago" honest.
  useEffect(() => {
    const id = window.setInterval(() => setTick((t) => t + 1), 30_000);
    return () => window.clearInterval(id);
  }, []);

  useEffect(() => {
    setEditing(null);
    setEditingLede(false);
    setToolbar(null);
    scroller.current?.scrollTo({ top: 0 });
  }, [doc.id]);

  useEffect(() => {
    if (!reveal) return;
    const el = page.current?.querySelector<HTMLElement>(`[data-block-id="${reveal.blockId}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    if (reveal.edit) setEditing(reveal.blockId);
    el?.classList.add("block--flash");
    const id = window.setTimeout(() => el?.classList.remove("block--flash"), 1200);
    return () => window.clearTimeout(id);
  }, [reveal]);

  // A brand-new document starts with the cursor in its title.
  const titleRef = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!doc.title && doc.revision === 0) titleRef.current?.focus();
  }, [doc.id, doc.title, doc.revision]);

  const setBlocks = useCallback(
    (fn: (blocks: Block[]) => Block[]) => updateDoc((d) => ({ ...d, blocks: fn(d.blocks) })),
    [updateDoc],
  );

  const onChange = useCallback(
    // A block the collaborator wrote in Auto mode is the person's once they edit it.
    (id: string, source: string) => setBlocks((blocks) => blocks.map((b) => (b.id === id ? { ...b, source, byAgent: undefined } : b))),
    [setBlocks],
  );

  const onAddAfter = useCallback(
    (id: string | null) => {
      const block: Block = { id: newId(), source: "" };
      setBlocks((blocks) => {
        const at = id ? blocks.findIndex((b) => b.id === id) : -1;
        const next = [...blocks];
        next.splice(at >= 0 ? at + 1 : next.length, 0, block);
        return next;
      });
      setEditing(block.id);
    },
    [setBlocks],
  );

  const onAddGraph = useCallback(
    (dim: 2 | 3) => {
      const code = dim === 2 ? "y = a \\sin(x)\na = 1 [0, 3]" : "z = \\sin(x)\\cos(y)";
      const block: Block = { id: newId(), source: `\`\`\`${dim === 2 ? "graph" : "graph3d"}\n${code}\n\`\`\`` };
      setBlocks((blocks) => {
        // A lone empty paragraph gives way to the graph.
        const last = blocks[blocks.length - 1];
        const rest = last && !last.source.trim() && !last.suggestion ? blocks.slice(0, -1) : blocks;
        return [...rest, block];
      });
    },
    [setBlocks],
  );

  const onRemoveEmpty = useCallback(
    (id: string) => {
      const index = doc.blocks.findIndex((b) => b.id === id);
      if (doc.blocks.length <= 1) return;
      setBlocks((blocks) => blocks.filter((b) => b.id !== id));
      setEditing(index > 0 ? doc.blocks[index - 1].id : null);
    },
    [doc.blocks, setBlocks],
  );

  const onSetStatus = useCallback(
    (id: string, status: Status | undefined, note: string | undefined) =>
      setBlocks((blocks) =>
        blocks.map((b) => {
          if (b.id !== id) return b;
          const { status: _s, note: _n, ...rest } = b;
          return { ...rest, ...(status ? { status } : {}), ...(status && note ? { note } : {}) };
        }),
      ),
    [setBlocks],
  );

  const onDeleteBlock = useCallback(
    (id: string) =>
      setBlocks((blocks) => {
        const next = blocks.filter((b) => b.id !== id);
        return next.length ? next : [{ id: newId(), source: "" }];
      }),
    [setBlocks],
  );

  const onStopEdit = useCallback(() => setEditing(null), []);

  // Show the Ask toolbar over a text selection inside the document.
  const updateToolbar = useCallback(() => {
    const selection = window.getSelection();
    const host = page.current;
    if (!selection || selection.isCollapsed || selection.rangeCount === 0 || !host) {
      setToolbar(null);
      return;
    }
    const range = selection.getRangeAt(0);
    const start = range.startContainer;
    const element = (start instanceof Element ? start : start.parentElement)?.closest<HTMLElement>("[data-block-id]");
    if (!element || !host.contains(element) || element.querySelector("textarea")) {
      setToolbar(null);
      return;
    }
    const rect = range.getBoundingClientRect();
    const origin = host.getBoundingClientRect();
    setToolbar({
      x: Math.min(Math.max(rect.left + rect.width / 2 - origin.left, 150), origin.width - 150),
      y: rect.top - origin.top,
      blockId: element.dataset.blockId!,
    });
  }, []);

  useEffect(() => {
    const onSelectionChange = () => {
      if (window.getSelection()?.isCollapsed) setToolbar(null);
    };
    document.addEventListener("selectionchange", onSelectionChange);
    return () => document.removeEventListener("selectionchange", onSelectionChange);
  }, []);

  const ask = (mode: Mode) => {
    if (!toolbar) return;
    onAsk(toolbar.blockId, mode);
    window.getSelection()?.removeAllRanges();
    setToolbar(null);
  };

  const origin = doc.origin;
  const edited = `${doc.revision > 0 ? `Revision ${doc.revision}, edited` : "Edited"} ${timeAgo(doc.updatedAt)}`;
  const source = origin
    ? `${origin.model ? "Transcribed" : "Imported"} from ${origin.names.length > 1 ? `${origin.names.length} files` : origin.names[0]}`
    : null;

  return (
    <main className={`document${focus ? " document--focus" : ""}`}>
      <header
        className={`doc-header${insetForWindowControls ? " doc-header--inset" : ""}`}
        data-tauri-drag-region
      >
        <div className="crumbs" data-tauri-drag-region>
          <span className="crumbs__project">{projectName}</span>
          <span className="crumbs__sep">/</span>
          <span className="crumbs__current">{doc.title || "Untitled"}</span>
        </div>
        <div className="doc-header__actions">
          <span className={`save-state save-state--${saveState}`}>
            {saveState === "saving" ? "Saving…" : saveState === "error" ? "Not saved" : "Saved"}
          </span>
          <Segmented
            label="View"
            value={texMode ? "tex" : "rendered"}
            onChange={(v) => onTexMode(v === "tex")}
            options={[
              { value: "rendered", label: "Rendered" },
              { value: "tex", label: "TeX" },
            ]}
          />
          {focus ? (
            <Tip content="Show the sidebar and the collaborator again" shortcut="Esc">
              <Button variant="secondary" size="sm" onClick={onToggleFocus}>
                <ExitFocus />
                Exit focus
              </Button>
            </Tip>
          ) : (
            <Tip content="Hide everything but the page" shortcut={shortcut(".")}>
              <Button variant="ghost" size="sm" className="doc-header__focus" onClick={onToggleFocus}>
                <Focus />
                Focus
              </Button>
            </Tip>
          )}
          <DropdownMenu onOpenChange={(open) => open && setConfirmDelete(false)}>
            <Tip content="Export, print, history and more">
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon-sm" aria-label="More">
                  <More />
                </Button>
              </DropdownMenuTrigger>
            </Tip>
            <DropdownMenuContent align="end" className="doc-menu">
              <DropdownMenuItem onSelect={() => void navigator.clipboard.writeText(documentAsText(doc, { statuses: false }))}>Copy as Markdown + LaTeX</DropdownMenuItem>
              <DropdownMenuItem onSelect={onEditNotation}>Macros and references…</DropdownMenuItem>
              <DropdownMenuItem onSelect={onShowHistory}>Version history…</DropdownMenuItem>
              <DropdownMenuItem onSelect={onShare}>Share a copy as a file…</DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem onSelect={onExport}>
                Export as LaTeX…
                <DropdownMenuShortcut>{shortcut("⇧E")}</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={onPrint}>
                Print or save as PDF…
                <DropdownMenuShortcut>{shortcut("P")}</DropdownMenuShortcut>
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem
                variant="destructive"
                onSelect={(e) => {
                  if (confirmDelete) return onDelete();
                  e.preventDefault();
                  setConfirmDelete(true);
                }}
              >
                {confirmDelete ? "Click again to delete" : "Delete document"}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      </header>

      {banner}

      <div className="doc-scroll" ref={scroller} onMouseUp={() => requestAnimationFrame(updateToolbar)}>
        <div className="doc-page" ref={page}>
          <div className="doc-row">
            <div />
            <div className="doc-head">
              {/* The page's heading is its title, which stays editable where it stands. */}
              <h1 className="doc-head__title">
                <input
                  ref={titleRef}
                  className="doc-title"
                  aria-label="Title"
                  value={doc.title}
                  placeholder="Untitled"
                  spellCheck={false}
                  onChange={(e) => updateDoc((d) => ({ ...d, title: e.target.value }))}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") {
                      e.preventDefault();
                      setEditingLede(true);
                    }
                  }}
                />
              </h1>
              {displayName && <p className="doc-author">{displayName}</p>}
              <p className="doc-meta">
                {edited}
                {source && <span className="doc-meta__source">{source}</span>}
              </p>
              {texMode || editingLede ? (
                <AutoTextarea
                  className="doc-lede doc-lede--source"
                  value={doc.lede}
                  autoFocus={editingLede}
                  placeholder="Add a summary of what this document sets out to do…"
                  onChange={(e) => updateDoc((d) => ({ ...d, lede: e.target.value }))}
                  onBlur={() => setEditingLede(false)}
                  onKeyDown={(e) => {
                    if (e.key === "Escape" || (e.key === "Enter" && !e.shiftKey)) {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                />
              ) : (
                <div
                  className={`doc-lede${doc.lede.trim() ? "" : " doc-lede--empty"}`}
                  onClick={() => window.getSelection()?.isCollapsed && setEditingLede(true)}
                >
                  {doc.lede.trim() ? <Markdown text={doc.lede} variant="doc" /> : "Add a summary"}
                </div>
              )}
            </div>
            <div />
          </div>

          <div className="doc-blocks">
            {numbered.map((nb) => (
              <BlockView
                key={nb.block.id}
                numbered={nb}
                texMode={texMode}
                editing={editing === nb.block.id}
                selected={selectedBlockId === nb.block.id}
                pin={pins.get(nb.block.id)}
                margin={margins.get(nb.block.id)}
                shortcut={shortcut}
                onStartEdit={setEditing}
                onChange={onChange}
                onStopEdit={onStopEdit}
                onAddAfter={onAddAfter}
                onRemoveEmpty={onRemoveEmpty}
                onSetStatus={onSetStatus}
                onDelete={onDeleteBlock}
                onAsk={(id) => onAsk(id, "ask")}
                onAccept={onAcceptSuggestion}
                onReject={onRejectSuggestion}
                onShowPage={onShowPage}
              />
            ))}
          </div>

          {references.length > 0 && (
            <div className="doc-row">
              <div />
              <section className="doc-references" aria-label="References">
                <h2 className="doc-references__title">References</h2>
                <ol>
                  {references.map((r) => (
                    <li key={r.key}>
                      <span className="doc-references__number">[{r.number}]</span>
                      <Markdown text={r.text} variant="doc" />
                    </li>
                  ))}
                </ol>
                <button type="button" className="link-button" onClick={onEditNotation}>
                  Edit references
                </button>
              </section>
              <div />
            </div>
          )}

          <div className="doc-row">
            <div />
            <div className="add-block-row">
              <button type="button" className="add-block" onClick={() => onAddAfter(null)}>
                <Plus size={13} />
                Add a paragraph
                <span>
                  or press <kbd>{shortcut("↵")}</kbd> while writing
                </span>
              </button>
              <span className="add-block-row__spacer" />
              <Tip content="A graph you can edit, like Desmos">
                <button type="button" className="add-block__extra" onClick={() => onAddGraph(2)}>
                  <GraphIcon size={12} />
                  Graph
                </button>
              </Tip>
              <Tip content="A 3D graph: surfaces, curves and points">
                <button type="button" className="add-block__extra" onClick={() => onAddGraph(3)}>
                  <GraphIcon size={12} />
                  3D graph
                </button>
              </Tip>
            </div>
            <div />
          </div>

          {toolbar && (
            <div className="selection-toolbar" style={{ left: toolbar.x, top: toolbar.y }} onMouseDown={(e) => e.preventDefault()}>
              <button type="button" className="selection-toolbar__ask" onClick={() => ask("ask")} title={`Ask the collaborator about this (${shortcut("L")})`}>
                Ask
              </button>
              <span className="selection-toolbar__sep" />
              {TOOLBAR_MODES.map((mode) => (
                <button key={mode} type="button" onClick={() => ask(mode)}>
                  {MODE_LABELS[mode]}
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

      {focus && (
        <div className="focus-pill" role="status">
          Focus mode. Press <kbd>Esc</kbd> to show the sidebar and the collaborator.
        </div>
      )}
    </main>
  );
}
