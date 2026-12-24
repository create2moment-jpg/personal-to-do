/** The page's menu: what was the side panel of the Projects list. Name, emoji, colour, area, kind, archive, delete. */
import { useQueryClient } from "@tanstack/react-query";
import { Archive, ArchiveRestore, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { invalidateTasks, keys, useProjects, useTaskCount } from "../../lib/queries";
import { PROJECT_COLORS } from "../../lib/projects";
import type { Project, ProjectKind } from "../../lib/types";
import { useKeptField } from "../../lib/useKeptField";
import { ConfirmDialog } from "../ConfirmDialog";
import { EmojiPicker } from "../EmojiPicker";
import { offerToArchiveNotes } from "../notes/moves";
import { Dialog } from "../primitives";

const KINDS: [ProjectKind, string, string][] = [
  ["ongoing", "Ongoing", "A stream that goes on: the page shows activity, no percent."],
  ["outcome", "Has an end", "The page shows how much is done."],
];

export function useProjectSave(project: Project) {
  const qc = useQueryClient();
  const refresh = () => {
    for (const k of [keys.projects, ["project-stats"], ["project-page"]]) void qc.invalidateQueries({ queryKey: k });
    invalidateTasks(qc);
  };
  const save = async (changes: Partial<Project>, ok?: string) => {
    try {
      await api.updateProject(project.id, changes);
      refresh();
      if (ok) toast.success(ok);
      return true;
    } catch (err) {
      toast.error(errorText(err));
      return false;
    }
  };
  const setArchived = async (archive: boolean) => {
    const saved = await save({ status: archive ? "archived" : "active" }, archive ? "Project archived" : "Project restored");
    if (saved && archive) void offerToArchiveNotes(project); // only an offer: its notes stay where they are
  };
  return { save, refresh, setArchived };
}

export function ProjectMenu({ open, onClose, project, filedBoards, onDeleted }: { open: boolean; onClose: () => void; project: Project; filedBoards: number; onDeleted: () => void }) {
  const [confirming, setConfirming] = useState(false);
  const { refresh } = useProjectSave(project);
  const { data: total = 0 } = useTaskCount({ project_id: project.id, top_level: true });
  return (
    <>
      <Dialog open={open} onClose={onClose} label="Project menu" width={520}>
        {open && (
          <Settings
            project={project}
            onDelete={() => {
              onClose();
              setConfirming(true);
            }}
            onClose={onClose}
          />
        )}
      </Dialog>
      <ConfirmDialog
        open={confirming}
        title={`Delete “${project.name}”?`}
        confirmLabel="Delete project"
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          void api
            .deleteProject(project.id)
            .then(() => {
              onDeleted();
              refresh();
              toast.success(`Project “${project.name}” deleted`, { description: "Its tasks are kept without a project; its notes are in the Inbox of Notes." });
            })
            .catch((e: Error) => toast.error(e.message))
        }
      >
        The project goes away; its {total} {total === 1 ? "task" : "tasks"} stay, without a project, and its notes go to the Inbox of Notes.
        {filedBoards > 0 && (filedBoards === 1 ? " The board filed under it stays in Boards, no longer filed." : ` The ${filedBoards} boards filed under it stay in Boards, no longer filed.`)} Archive it instead to hide it but keep it.
      </ConfirmDialog>
    </>
  );
}

function Settings({ project, onDelete, onClose }: { project: Project; onDelete: () => void; onClose: () => void }) {
  const { save, setArchived } = useProjectSave(project);
  const { data: projects = [] } = useProjects();
  const areas = [...new Set(projects.map((p) => p.area).filter(Boolean))] as string[];
  const name = useKeptField("project.name", project.id, project.name, { required: true, hold: true, onSaved: () => toast.success("Renamed") });
  const area = useKeptField("project.area", project.id, project.area ?? "", { hold: true, onSaved: () => toast.success("Area saved") });
  const archived = project.status === "archived";
  const leave = (e: React.KeyboardEvent<HTMLInputElement>) => e.key === "Enter" && e.currentTarget.blur();
  return (
    <div className="pp-menu">
      <h3>Project</h3>
      <div className="pp-menu-row">
        <EmojiPicker value={project.emoji} label="Project emoji" onChange={(e) => void save({ emoji: e })} />
        <input className="input pp-menu-name" ref={name.ref} value={name.value} placeholder="Name" aria-label="Project name" onChange={(e) => name.change(e.target.value)} onBlur={() => void name.flush()} onKeyDown={leave} />
      </div>
      <label className="pp-field">
        <span>Area</span>
        <input className="input" ref={area.ref} value={area.value} placeholder="e.g. Work, Home" aria-label="Project area" list="project-areas" onChange={(e) => area.change(e.target.value)} onBlur={() => void area.flush()} onKeyDown={leave} />
        <datalist id="project-areas">
          {areas.map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
      </label>
      <div className="pp-field">
        <span>Colour</span>
        <div className="swatches" role="group" aria-label="Project colour">
          {PROJECT_COLORS.map((c) => (
            <button type="button" key={c} className="swatch" style={{ background: c }} aria-pressed={c === project.color} aria-label={`Colour ${c}`} onClick={() => void save({ color: c })} />
          ))}
        </div>
      </div>
      <div className="pp-field">
        <span>Kind</span>
        <div className="segmented" role="group" aria-label="Kind of project">
          {KINDS.map(([id, label]) => (
            <button type="button" key={id} aria-pressed={project.kind === id} onClick={() => project.kind !== id && void save({ kind: id })}>
              {label}
            </button>
          ))}
        </div>
        <small className="faint">{KINDS.find(([id]) => id === project.kind)![2]}</small>
      </div>
      <div className="pp-menu-foot">
        <button type="button" className="btn sm" onClick={() => void setArchived(!archived)}>
          {archived ? <ArchiveRestore /> : <Archive />} {archived ? "Unarchive" : "Archive"}
        </button>
        <button type="button" className="btn sm ghost danger" onClick={onDelete}>
          <Trash2 /> Delete
        </button>
        <button type="button" className="btn sm primary pp-menu-done" onClick={onClose}>
          Done
        </button>
      </div>
    </div>
  );
}
