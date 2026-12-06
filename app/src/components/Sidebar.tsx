import { useState } from "react";
import { initials } from "../lib/text";
import type { DocumentSummary, Project } from "../lib/types";
import type { UpdateStatus } from "../lib/useUpdates";
import { ChevronDown, ChevronRight, Gear, ImportFile, Plus, Search, StatusGlyph, Trash } from "./Icons";
import { STATUS_INFO } from "../lib/doc";
import { ThemeSwitch } from "./ThemeSwitch";
import { Button } from "./ui/button";
import { Kbd } from "./ui/kbd";
import { Tip } from "./ui/tooltip";

interface Props {
  projects: Project[];
  documents: DocumentSummary[];
  activeId: string | null;
  displayName: string;
  showWindowControlsSpace: boolean;
  shortcut: (keys: string) => string;
  onOpen: (id: string) => void;
  onNewDocument: (projectId?: string) => void;
  onNewProject: () => Promise<Project>;
  onImport: () => void;
  onToggleProject: (project: Project) => void;
  onRenameProject: (project: Project, name: string) => void;
  onDeleteProject: (project: Project) => void;
  onSearch: () => void;
  onSettings: () => void;
  update: UpdateStatus;
  onRestartToUpdate: () => void;
}

export function Sidebar({
  projects,
  documents,
  activeId,
  displayName,
  showWindowControlsSpace,
  shortcut,
  onOpen,
  onNewDocument,
  onNewProject,
  onImport,
  onToggleProject,
  onRenameProject,
  onDeleteProject,
  onSearch,
  onSettings,
  update,
  onRestartToUpdate,
}: Props) {
  const [renaming, setRenaming] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);

  return (
    <aside className="sidebar" aria-label="Sidebar">
      <div className={`sidebar__chrome${showWindowControlsSpace ? "" : " sidebar__chrome--compact"}`} data-tauri-drag-region />
      <div className="sidebar__brand" data-tauri-drag-region>
        <span className="wordmark">Theoremis</span>
      </div>

      <div className="sidebar__nav">
        <button type="button" className="sidebar__search" onClick={onSearch}>
          <Search />
          <span>Search</span>
          <Kbd>{shortcut("K")}</Kbd>
        </button>
        <button type="button" className="sidebar__row" onClick={() => onNewDocument()}>
          <Plus size={14} />
          <span className="sidebar__label">New document</span>
          <Kbd>{shortcut("N")}</Kbd>
        </button>
        <Tip content="Import a paper, photos of notes, LaTeX, Markdown or Word" side="right">
          <button type="button" className="sidebar__row" onClick={onImport}>
            <ImportFile size={14} />
            <span className="sidebar__label">Import</span>
            <Kbd>{shortcut("O")}</Kbd>
          </button>
        </Tip>
      </div>

      <div className="sidebar__section">
        <span>Projects</span>
        <Tip content="New project">
          <Button variant="ghost" size="icon-xs" aria-label="New project" onClick={async () => setRenaming((await onNewProject()).id)}>
            <Plus />
          </Button>
        </Tip>
      </div>

      <nav className="tree" aria-label="Projects">
        {projects.length === 0 && <p className="tree__empty">No projects yet.</p>}
        {projects.map((project) => {
          const docs = documents.filter((d) => d.projectId === project.id);
          const expanded = !project.collapsed;
          return (
            <div key={project.id}>
              <div
                className={`tree__project${expanded ? " is-expanded" : ""}`}
                onClick={() => renaming !== project.id && onToggleProject(project)}
                onMouseLeave={() => confirmDelete === project.id && setConfirmDelete(null)}
              >
                <span className="tree__chevron">{expanded ? <ChevronDown /> : <ChevronRight />}</span>
                {renaming === project.id ? (
                  <input
                    className="tree__rename"
                    autoFocus
                    defaultValue={project.name}
                    onClick={(e) => e.stopPropagation()}
                    onFocus={(e) => e.currentTarget.select()}
                    onBlur={(e) => {
                      onRenameProject(project, e.currentTarget.value);
                      setRenaming(null);
                    }}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") e.currentTarget.blur();
                      if (e.key === "Escape") {
                        e.currentTarget.value = project.name;
                        e.currentTarget.blur();
                      }
                    }}
                  />
                ) : (
                  <span
                    className="tree__name"
                    onDoubleClick={(e) => {
                      e.stopPropagation();
                      setRenaming(project.id);
                    }}
                    title="Double-click to rename"
                  >
                    {project.name}
                  </span>
                )}
                {confirmDelete === project.id ? (
                  <button
                    type="button"
                    className="tree__confirm"
                    onClick={(e) => {
                      e.stopPropagation();
                      setConfirmDelete(null);
                      onDeleteProject(project);
                    }}
                  >
                    Delete{docs.length ? ` ${docs.length}` : ""}
                  </button>
                ) : (
                  <span className="tree__actions">
                    <Tip content="New document">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`New document in ${project.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          onNewDocument(project.id);
                        }}
                      >
                        <Plus />
                      </Button>
                    </Tip>
                    <Tip content="Delete project">
                      <Button
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Delete ${project.name}`}
                        onClick={(e) => {
                          e.stopPropagation();
                          setConfirmDelete(project.id);
                        }}
                      >
                        <Trash />
                      </Button>
                    </Tip>
                  </span>
                )}
                <span className="tree__count">{docs.length}</span>
              </div>

              {expanded && (
                <div className="tree__docs">
                  {docs.length === 0 && (
                    <button type="button" className="tree__doc tree__doc--empty" onClick={() => onNewDocument(project.id)}>
                      New document
                    </button>
                  )}
                  {docs.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      className={`tree__doc${d.id === activeId ? " is-active" : ""}`}
                      title={STATUS_INFO[d.status ?? "open"].meaning}
                      onClick={() => onOpen(d.id)}
                    >
                      <StatusGlyph status={d.status ?? "open"} size={8} />
                      <span className="tree__doc-title">{d.title || "Untitled"}</span>
                      {d.pending > 0 && (
                        <span className="pending-count" title="Collaborator suggestions awaiting your review">
                          {d.pending}
                        </span>
                      )}
                    </button>
                  ))}
                </div>
              )}
            </div>
          );
        })}
      </nav>

      <div className="sidebar__footer">
        {(update.kind === "ready" || update.kind === "installing") && (
          <button
            type="button"
            className="sidebar__row sidebar__row--update"
            onClick={onRestartToUpdate}
            disabled={update.kind === "installing"}
            title={`Install Theoremis ${update.version} and restart`}
          >
            <span className="update-dot" aria-hidden="true" />
            <span className="sidebar__label">{update.kind === "installing" ? "Updating…" : `Restart to update to ${update.version}`}</span>
          </button>
        )}
        <div className="sidebar__account">
          <Tip content="Settings" shortcut={shortcut(",")} side="top" align="start">
            <button type="button" className="sidebar__row sidebar__row--user" onClick={onSettings} aria-label={displayName ? `Settings for ${displayName}` : "Settings"}>
              {/* Initials drawn by CSS, so the button is named by what it says, not by the badge. */}
              {displayName && <span className="avatar" data-initials={initials(displayName)} aria-hidden="true" />}
              <span className="sidebar__label">{displayName || "Settings"}</span>
              <Gear />
            </button>
          </Tip>
          <ThemeSwitch shortcut={shortcut("⇧D")} />
        </div>
      </div>
    </aside>
  );
}
