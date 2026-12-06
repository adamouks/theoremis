import { useState, type DragEvent, type ReactNode } from "react";
import { AgentAvatar, COLLABORATOR_AGENT } from "./ai/AgentAvatar";
import { FileText, ImportFile, Picture } from "./Icons";

export type DropTarget = "new" | "append" | "ask" | "insert";

interface Props {
  /** The open document's title, when there is one to add to. */
  documentTitle: string | null;
  /** Whether the collaborator is open to take files with a question. */
  canAsk: boolean;
  /** Whether a paragraph is open for editing, to put images into. */
  canInsert: boolean;
  onDrop: (files: File[], target: DropTarget) => void;
  /** Files dropped between the zones: nothing is done with them. */
  onCancel: () => void;
}

/** The zone a drag is over, from the element it is over. */
function zoneAt(e: DragEvent): DropTarget | null {
  const el = e.target instanceof Element ? e.target.closest("[data-drop-target]") : null;
  return (el?.getAttribute("data-drop-target") as DropTarget | null) ?? null;
}

/**
 * Shown while files are dragged over the window: drop to import as a new document or into
 * this one, to put images into the paragraph being edited, or to ask the collaborator. The app
 * shows and hides it (App.tsx); it only says which zone the files are over.
 */
export function DropOverlay({ documentTitle, canAsk, canInsert, onDrop, onCancel }: Props) {
  const [over, setOver] = useState<DropTarget | null>(null);

  const zone = (target: DropTarget, icon: ReactNode, title: string, text: string) => (
    <div className={`drop-zone${over === target ? " is-over" : ""}`} data-drop-target={target}>
      <span className="drop-zone__icon">{icon}</span>
      <span className="drop-zone__title">{title}</span>
      <span className="drop-zone__text">{text}</span>
    </div>
  );

  return (
    <div
      className="drop-overlay"
      role="region"
      aria-label="Drop files"
      // The zone under the files comes from where each dragover lands, not from enter and leave
      // events on the zones, which WebKit sends without saying where the drag went.
      onDragOver={(e) => {
        e.preventDefault();
        const target = zoneAt(e);
        e.dataTransfer.dropEffect = target ? "copy" : "none";
        setOver(target);
      }}
      onDrop={(e) => {
        e.preventDefault();
        const target = zoneAt(e);
        const files = [...e.dataTransfer.files];
        if (target && files.length) onDrop(files, target);
        else onCancel();
      }}
    >
      <div className="drop-overlay__zones">
        {canInsert && zone("insert", <Picture size={18} />, "Insert into this paragraph", "Images go where the cursor is.")}
        {zone("new", <ImportFile size={18} />, "Import as a new document", "Papers, photos of notes, LaTeX, Markdown, Word or notebooks.")}
        {documentTitle !== null &&
          zone("append", <FileText size={18} />, `Add to “${documentTitle || "Untitled"}”`, "Transcribed onto the end of this document.")}
        {canAsk &&
          zone("ask", <AgentAvatar agent={COLLABORATOR_AGENT} size={30} working={over === "ask"} />, "Ask the collaborator about it", "Attached to your next question.")}
      </div>
    </div>
  );
}
