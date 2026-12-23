import { useKeptField } from "../lib/useKeptField";
import { SavingFields, useSaving } from "../components/saving";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { Archive, ArchiveRestore, FolderKanban, Plus, Trash2 } from "lucide-react";
import { forwardRef, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { offerToArchiveNotes } from "../components/notes/moves";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { EmojiPicker } from "../components/EmojiPicker";
import { EmptyState } from "../components/primitives";
import { TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { planTaskFor } from "../lib/bulk";
import { dropProps } from "../lib/drop";
import { invalidateTasks, keys, useTaskCount, useTasks, useToggleDone } from "../lib/queries";
import type { Project } from "../lib/types";
import { useUi } from "../lib/ui-store";
import "../styles/planning.css";
import { errorText } from "../lib/errors";
import { readableOn } from "../lib/contrast";

const COLORS = ["#5b5ee6", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#d946ef", "#64748b"];

export function ProjectsView() {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  // Archived projects only load when asked for; the key is under "projects", so every edit refreshes both.
  const { data: projects = [] } = useQuery({ queryKey: [...keys.projects, showArchived ? "all" : "active"], queryFn: showArchived ? api.allProjects : api.projects });
  // True totals from the server (a task list would stop at its page size).
  const { data: stats = {} } = useQuery({ queryKey: ["project-stats"], queryFn: api.projectStats });
  const [selected, setSelected] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const { saving, run } = useSaving();
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [color, setColor] = useState(COLORS[0]!);
  const [emoji, setEmoji] = useState<string | null>(null);
  const [overProject, setOverProject] = useState<string | null>(null);
  const detail = useRef<HTMLElement>(null);
  useEffect(() => {
    // The panel sits beside the cards on wide screens; on phones it is above them: bring it into view.
    if (selected && window.matchMedia("(max-width: 1100px)").matches) detail.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [selected]);

  const areas = [...new Set(projects.map((p) => p.area ?? "Unsorted"))].sort();
  const selectedProject = projects.find((p) => p.id === selected);

  return (
    <div className="page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Projects</h1>
          <div className="page-sub">Outcomes you’re driving, grouped by area of responsibility.</div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label className="check-label">
            <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
          </label>
          <button className="btn primary" onClick={() => setCreating((c) => !c)}>
            <Plus /> New project
          </button>
        </div>
      </header>


      {creating && (
        <motion.form
          className="card"
          style={{ padding: 16, marginBottom: 18, display: "flex", gap: 10, alignItems: "center", flexWrap: "wrap" }}
          initial={{ opacity: 0, y: -6 }}
          animate={{ opacity: 1, y: 0 }}
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              await api.createProject({ name, area: area || undefined, color, emoji });
              void qc.invalidateQueries({ queryKey: keys.projects });
              toast.success(`Project “${name}” created`);
              setName("");
              setEmoji(null);
              setCreating(false);
            });
          }}
        >
          <SavingFields saving={saving}>
            <EmojiPicker value={emoji} onChange={setEmoji} label="Project emoji" />
            <input className="input" style={{ flex: 2, minWidth: 200 }} placeholder="Project name" value={name} onChange={(e) => setName(e.target.value)} autoFocus required />
            <input className="input" style={{ flex: 1, minWidth: 140 }} placeholder="Area (e.g. Work, Home)" value={area} onChange={(e) => setArea(e.target.value)} list="areas" />
            <datalist id="areas">
              {areas.map((a) => (
                <option key={a} value={a} />
              ))}
            </datalist>
            <div className="swatches" role="group" aria-label="Color">
              {COLORS.map((c) => (
                <button type="button" key={c} className="swatch" style={{ background: c }} aria-pressed={c === color} aria-label={c} onClick={() => setColor(c)} />
              ))}
            </div>
            <button className="btn primary" type="submit">
              {saving ? "Saving…" : "Create"}
            </button>
          </SavingFields>
        </motion.form>
      )}

      <div className={selectedProject ? "projects-layout has-detail" : "projects-layout"}>
        <div className="projects-main">
        {projects.length === 0 ? (
          <EmptyState icon={FolderKanban} title="No projects yet">
            Projects group related tasks and notes. Create one, then use <code>+project-name</code> in quick capture.
          </EmptyState>
        ) : (
          areas.map((a) => (
            <section key={a}>
              <div className="group-head">
                <h3>{a}</h3>
              </div>
              <div className="projects-grid">
                {projects
                  .filter((p) => (p.area ?? "Unsorted") === a)
                  .map((p) => {
                    const s = stats[p.id] ?? { open: 0, done: 0 };
                    const total = s.open + s.done;
                    const color = p.color ?? "#64748b";
                    return (
                      <button
                        key={p.id}
                        className={`card project-card ${selected === p.id ? "active" : ""} ${overProject === p.id ? "drop-over-zone" : ""} ${p.status === "archived" ? "archived" : ""}`}
                        onClick={() => setSelected(selected === p.id ? null : p.id)}
                        {...dropProps(`project:${p.id}`, (o) => setOverProject(o ? p.id : null))}
                        title="Drop a task here to move it into this project"
                      >
                        <div className={`project-icon${p.emoji ? " emoji" : ""}`} style={{ background: p.emoji ? undefined : color, color: p.emoji ? undefined : readableOn(color) }}>
                          {p.emoji ?? p.name[0]}
                        </div>
                        <h4>
                          {p.name}
                          {p.status === "archived" && <span className="chip">Archived</span>}
                        </h4>
                        <div className="faint" style={{ fontSize: "0.8929rem" }}>
                          {s.open} open · {s.done} done
                        </div>
                        <div className="project-bar">
                          <motion.i initial={{ width: 0 }} animate={{ width: `${total ? (s.done / total) * 100 : 0}%` }} style={{ background: color }} />
                        </div>
                      </button>
                    );
                  })}
              </div>
            </section>
          ))
        )}
        </div>
        {selectedProject && <ProjectDetail key={selectedProject.id} ref={detail} project={selectedProject} areas={areas} hidesArchived={!showArchived} onGone={() => setSelected(null)} />}
      </div>
    </div>
  );
}


/** The selected project: edit it, archive it, delete it, and see its tasks. */
const ProjectDetail = forwardRef<HTMLElement, { project: Project; areas: string[]; hidesArchived: boolean; onGone: () => void }>(function ProjectDetail({ project, areas, hidesArchived, onGone }, ref) {
  const ui = useUi();
  const qc = useQueryClient();
  const toggleDone = useToggleDone();
  const name = useKeptField("project.name", project.id, project.name, { required: true, hold: true, onSaved: () => toast.success("Renamed") });
  const area = useKeptField("project.area", project.id, project.area ?? "", { hold: true, onSaved: () => toast.success("Area saved") });
  const [confirming, setConfirming] = useState(false);
  const { data: allBoards } = useQuery({ queryKey: ["boards"], queryFn: api.boards, enabled: confirming, staleTime: 0 });
  const filedBoards = allBoards?.filter((b) => !b.is_template && b.project_id === project.id).length ?? 0;
  const where = { project_id: project.id, top_level: true };
  const [limit, setLimit] = useState(500);
  const { data: tasks = [] } = useTasks({ ...where, limit });
  const { data: total = tasks.length } = useTaskCount(where);
  const sorted = [...tasks].sort((a, b) => Number(a.status === "done") - Number(b.status === "done") || a.priority - b.priority);
  const archived = project.status === "archived";

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: keys.projects });
    void qc.invalidateQueries({ queryKey: ["project-stats"] });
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
  const toggleArchived = async () => {
    const saved = await save({ status: archived ? "active" : "archived" }, archived ? "Project restored" : "Project archived");
    // an archived project leaves the list: close its panel so a later click on its card opens it, not closes it
    if (saved && !archived && hidesArchived) onGone();
    if (saved && !archived) void offerToArchiveNotes(project); // only an offer: its notes stay where they are
  };

  return (
    <motion.section ref={ref} className="card project-detail" aria-label={`Project ${project.name}`} initial={{ opacity: 0, y: -6 }} animate={{ opacity: 1, y: 0 }}>
      <div className="project-edit">
        <EmojiPicker value={project.emoji} label="Project emoji" onChange={(e) => void save({ emoji: e })} />
        <input
          className="input project-name-input"
          ref={name.ref}
          value={name.value}
          placeholder="Name"
          aria-label="Project name"
          onChange={(e) => name.change(e.target.value)}
          onBlur={() => void name.flush()}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <input
          className="input project-area-input"
          ref={area.ref}
          value={area.value}
          placeholder="Area"
          aria-label="Project area"
          list="project-areas"
          onChange={(e) => area.change(e.target.value)}
          onBlur={() => void area.flush()}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <datalist id="project-areas">
          {areas.filter((a) => a !== "Unsorted").map((a) => (
            <option key={a} value={a} />
          ))}
        </datalist>
        <div className="swatches" role="group" aria-label="Project colour">
          {COLORS.map((c) => (
            <button type="button" key={c} className="swatch" style={{ background: c }} aria-pressed={c === project.color} aria-label={`Colour ${c}`} onClick={() => void save({ color: c })} />
          ))}
        </div>
        <div className="project-edit-actions">
          <button className="btn sm" onClick={() => void toggleArchived()}>
            {archived ? <ArchiveRestore /> : <Archive />} {archived ? "Unarchive" : "Archive"}
          </button>
          <button className="btn sm ghost danger" onClick={() => setConfirming(true)}>
            <Trash2 /> Delete
          </button>
        </div>
      </div>
      <div className="group-head">
        <h3>Tasks</h3>
        <span className="faint">
          {total} {total === 1 ? "task" : "tasks"}
          {tasks.length < total && ` · showing ${tasks.length}`}
        </span>
      </div>
      <div className="list">
        {sorted.map((t) => (
          <TaskCard key={t.id} task={t} onOpen={ui.openTask} onToggleDone={toggleDone} onPlan={planTaskFor} showSchedule />
        ))}
        {sorted.length === 0 && <div className="faint">No tasks yet.</div>}
        {tasks.length < total && (
          <button className="btn show-more" onClick={() => setLimit((l) => l + 500)}>
            Show {Math.min(500, total - tasks.length)} more · {tasks.length} of {total}
          </button>
        )}
      </div>
      <ConfirmDialog
        open={confirming}
        title={`Delete “${project.name}”?`}
        confirmLabel="Delete project"
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          void api
            .deleteProject(project.id)
            .then(() => {
              refresh();
              onGone();
              toast.success(`Project “${project.name}” deleted`, { description: "Its tasks are kept without a project; its notes are in the Inbox of Notes." });
            })
            .catch((e: Error) => toast.error(e.message))
        }
      >
        The project goes away; its {total} {total === 1 ? "task" : "tasks"} stay, without a project, and its notes go to the Inbox of Notes.{filedBoards > 0 && (filedBoards === 1 ? " The board filed under it stays in Boards, no longer filed." : ` The ${filedBoards} boards filed under it stay in Boards, no longer filed.`)} Archive it instead to hide it but keep it.
      </ConfirmDialog>
    </motion.section>
  );
});
