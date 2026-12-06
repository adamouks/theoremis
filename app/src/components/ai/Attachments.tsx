// Files attached to a question, after assistant-ui's attachments (MIT, see THIRD_PARTY_NOTICES.md):
// a picture is a square thumbnail and any other file a small card with its name. Either opens a
// preview of what the model is given: the picture, a PDF's pages, or a file's text.

import { useContext, useEffect, useRef, useState } from "react";
import { assetUrl } from "../../lib/api";
import type { Attachment } from "../../lib/types";
import { ChevronLeft, ChevronRight, Close, FileText, Picture } from "../Icons";
import { MediaContext } from "../Markdown";
import { Button } from "../ui/button";
import { Modal } from "../ui/modal";

/** A file as its tile shows it, while it is read or once it has been. */
export interface AttachedFile {
  name: string;
  /** Shown as a thumbnail, rather than by name. */
  picture: boolean;
  /** What it was read as; unknown until it has been. */
  kind?: Attachment["kind"];
  /** Its pictures as URLs: the picture itself, or a PDF's first pages. */
  images: string[];
  text?: string;
  pages?: number;
  reading?: boolean;
  error?: string;
}

/** Files read as text, by extension, as people call them. */
const TEXT_KINDS: Record<string, string> = {
  tex: "LaTeX",
  ltx: "LaTeX",
  bib: "BibTeX",
  md: "Markdown",
  markdown: "Markdown",
  docx: "Word document",
  ipynb: "Notebook",
  lean: "Lean",
  py: "Python",
  sage: "Sage",
};

/** What a file is, in a word or two: "12 pages" for a PDF, "LaTeX" for a .tex file. */
function describe(file: AttachedFile): string {
  if (file.error) return "Couldn’t read";
  if (file.reading) return "Reading…";
  if (file.kind === "pdf") return file.pages === 1 ? "1 page" : `${file.pages ?? file.images.length} pages`;
  if (file.kind === "image") return "Image";
  const extension = /\.([a-z0-9]+)$/i.exec(file.name)?.[1]?.toLowerCase();
  return (extension && TEXT_KINDS[extension]) || "Text";
}

/** One attached file. In the composer it can be removed; anywhere, it opens a preview once read. */
export function AttachmentTile({ file, large = false, onRemove }: { file: AttachedFile; large?: boolean; onRemove?: () => void }) {
  const [open, setOpen] = useState(false);
  const state = file.error ? "failed" : file.reading ? "reading" : "ready";
  const viewable = state === "ready" && (file.images.length > 0 || !!file.text);
  // A card's name includes what it shows, so it can be found by what it says.
  const label = file.picture
    ? `${viewable ? "Preview " : ""}${file.name}${state === "failed" ? ", couldn’t be read" : state === "reading" ? ", reading" : ""}`
    : `${viewable ? "Preview " : ""}${file.name}, ${describe(file)}`;
  const mark = state === "reading" ? <span className="spinner" /> : state === "failed" ? <span className="attachment__alert">!</span> : null;

  return (
    <div
      className={`attachment attachment--${file.picture ? "picture" : "file"} is-${state}${large ? " is-large" : ""}${onRemove ? " has-remove" : ""}`}
    >
      <button
        type="button"
        className="attachment__tile"
        aria-label={label}
        aria-disabled={!viewable || undefined}
        title={file.error ?? file.name}
        onClick={() => viewable && setOpen(true)}
      >
        {file.picture ? (
          <>
            {file.images[0] ? <img src={file.images[0]} alt="" draggable={false} /> : <Picture size={16} />}
            {mark && (
              <span className="attachment__overlay" aria-hidden="true">
                {mark}
              </span>
            )}
          </>
        ) : (
          <>
            <span className="attachment__thumb" aria-hidden="true">
              {mark ?? (file.images[0] ? <img src={file.images[0]} alt="" draggable={false} /> : <FileText size={14} />)}
            </span>
            <span className="attachment__text">
              <span className="attachment__name">{file.name}</span>{" "}
              <span className="attachment__meta">{describe(file)}</span>
            </span>
          </>
        )}
      </button>
      {onRemove && (
        <button type="button" className="attachment__remove" aria-label={`Remove ${file.name}`} title="Remove" onClick={onRemove}>
          <Close size={8} strokeWidth={1.8} />
        </button>
      )}
      {open && <AttachmentPreview file={file} onClose={() => setOpen(false)} />}
    </div>
  );
}

/** What a question was sent with, above it. A picture sent alone is shown larger. */
export function SentAttachments({ attachments }: { attachments: Attachment[] }) {
  const docId = useContext(MediaContext);
  if (!docId) return null;
  const lone = attachments.length === 1 && attachments[0].kind === "image";
  return (
    <div className="attachments">
      {attachments.map((a, i) => (
        <AttachmentTile
          key={i}
          large={lone}
          file={{
            name: a.name,
            picture: a.kind === "image" && a.images.length > 0,
            kind: a.kind,
            images: a.images.map((name) => assetUrl(docId, name)),
            text: a.text,
            pages: a.pages,
          }}
        />
      ))}
    </div>
  );
}

/** A file at full size: a picture, a PDF a page at a time, or the text read from a file. */
function AttachmentPreview({ file, onClose }: { file: AttachedFile; onClose: () => void }) {
  const [page, setPage] = useState(0);
  const [loaded, setLoaded] = useState(false);
  const closeButton = useRef<HTMLButtonElement>(null);
  const count = file.images.length;

  // Arrow keys turn the pages. Escape, focus and the page behind are the dialog's (ui/modal).
  useEffect(() => {
    if (count < 2) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "ArrowRight") setPage((p) => Math.min(count - 1, p + 1));
      else if (e.key === "ArrowLeft") setPage((p) => Math.max(0, p - 1));
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [count]);

  const meta =
    file.kind === "pdf" && file.pages && file.pages > count ? `${file.pages} pages, the first ${count} shown` : file.picture ? "" : describe(file);

  return (
    <Modal
      onClose={onClose}
      title={`Preview of ${file.name}`}
      overlayClassName="preview"
      className={`preview__frame${count ? "" : " preview__frame--text"}`}
      onOpenAutoFocus={(e) => {
        e.preventDefault();
        closeButton.current?.focus();
      }}
    >
      {count > 0 ? (
        <img
          className={`preview__image${loaded ? " is-loaded" : ""}`}
          src={file.images[page]}
          alt={count > 1 ? `${file.name}, page ${page + 1}` : file.name}
          onLoad={() => setLoaded(true)}
        />
      ) : (
        <pre className="preview__text" tabIndex={0}>
          {file.text}
        </pre>
      )}
      <div className="preview__bar">
        <span className="preview__name" title={file.name}>
          {file.name}
        </span>
        {meta && <span className="preview__meta">{meta}</span>}
        {count > 1 && (
          <span className="preview__pager">
            <Button variant="ghost" size="icon-sm" aria-label="Previous page" disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
              <ChevronLeft />
            </Button>
            <span aria-live="polite">
              Page {page + 1} of {count}
            </span>
            <Button variant="ghost" size="icon-sm" aria-label="Next page" disabled={page === count - 1} onClick={() => setPage((p) => p + 1)}>
              <ChevronRight />
            </Button>
          </span>
        )}
      </div>
      <button ref={closeButton} type="button" className="preview__close" aria-label="Close preview" onClick={onClose}>
        <Close size={9} strokeWidth={1.8} />
      </button>
    </Modal>
  );
}
