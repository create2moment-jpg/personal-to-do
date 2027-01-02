import { SavingFields, useSaving } from "../components/saving";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { motion } from "framer-motion";
import { FolderKanban, Plus } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { EmojiPicker } from "../components/EmojiPicker";
import { EmptyState } from "../components/primitives";
import { ProjectIcon } from "../components/project/ProjectIcon";
import { SideBySide } from "../components/project/SideBySide";
import { api } from "../lib/api";
import { dropProps } from "../lib/drop";
import { openProject, PROJECT_COLORS, PROJECT_KINDS } from "../lib/projects";
import { keys } from "../lib/queries";
import type { ProjectKind } from "../lib/types";
import "../styles/planning.css";
import "../styles/projects.css";

export function ProjectsView({ side = false }: { side?: boolean }) {
  const qc = useQueryClient();
  const [showArchived, setShowArchived] = useState(false);
  // Archived projects only load when asked for; the key is under "projects", so every edit refreshes both.
  const { data: projects = [] } = useQuery({ queryKey: [...keys.projects, showArchived ? "all" : "active"], queryFn: showArchived ? api.allProjects : api.projects });
  // True totals from the server (a task list would stop at its page size).
  const { data: stats = {} } = useQuery({ queryKey: ["project-stats"], queryFn: api.projectStats });
  const [creating, setCreating] = useState(false);
  const { saving, run } = useSaving();
  const [name, setName] = useState("");
  const [area, setArea] = useState("");
  const [color, setColor] = useState(PROJECT_COLORS[0]!);
  const [emoji, setEmoji] = useState<string | null>(null);
  const [kind, setKind] = useState<ProjectKind>("ongoing");
  const [overProject, setOverProject] = useState<string | null>(null);
  const areas = [...new Set(projects.map((p) => p.area ?? "Unsorted"))].sort();

  return (
    <div className={side ? "page pp-sbs-page" : "page"}>
      <header className="page-head projects-head">
        <div>
          <h1 className="page-title">Projects</h1>
          <div className="page-sub">Your streams of work, grouped by area.</div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <div className="segmented" role="group" aria-label="View">
            <button type="button" aria-pressed={!side} onClick={() => (window.location.hash = "#/projects")}>
              Cards
            </button>
            <button type="button" aria-pressed={side} onClick={() => (window.location.hash = "#/projects/side-by-side")}>
              Side by side
            </button>
          </div>
          {!side && (
            <label className="check-label">
              <input type="checkbox" checked={showArchived} onChange={(e) => setShowArchived(e.target.checked)} /> Show archived
            </label>
          )}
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
              await api.createProject({ name, area: area || undefined, color, emoji, kind });
              void qc.invalidateQueries({ queryKey: keys.projects });
              toast.success(`Project “${name}” created`);
              setName("");
              setEmoji(null);
              setKind("ongoing");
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
              {PROJECT_COLORS.map((c) => (
                <button type="button" key={c} className="swatch" style={{ background: c }} aria-pressed={c === color} aria-label={c} onClick={() => setColor(c)} />
              ))}
            </div>
            <div className="segmented" role="group" aria-label="Kind of project">
              {PROJECT_KINDS.map(([id, label, what]) => (
                <button type="button" key={id} title={what} aria-pressed={kind === id} onClick={() => setKind(id)}>
                  {label}
                </button>
              ))}
            </div>
            <button className="btn primary" type="submit">
              {saving ? "Saving…" : "Create"}
            </button>
          </SavingFields>
        </motion.form>
      )}

        {side ? (
          <SideBySide />
        ) : projects.length === 0 ? (
          <EmptyState icon={FolderKanban} title="No projects yet">
            Projects group related tasks and notes. Create one, then use <code>+project-name</code> in quick capture.
          </EmptyState>
        ) : (
          <div className="pj-areas">
            {areas.map((a) => {
              const inArea = projects.filter((p) => (p.area ?? "Unsorted") === a);
              return (
                <section key={a} style={{ "--n": Math.min(inArea.length, 3) } as React.CSSProperties}>
                  <div className="group-head">
                    <h3>{a}</h3>
                  </div>
                  <div className="projects-grid">
                    {inArea.map((p) => {
                      const s = stats[p.id] ?? { open: 0, done: 0 };
                      const total = s.open + s.done;
                      return (
                        <button
                          key={p.id}
                          className={`project-card ${overProject === p.id ? "drop-over-zone" : ""} ${p.status === "archived" ? "archived" : ""}`}
                          style={{ "--c": p.color ?? "#64748b" } as React.CSSProperties}
                          onClick={() => openProject(p.id)}
                          {...dropProps(`project:${p.id}`, (o) => setOverProject(o ? p.id : null))}
                          title="Drop a task here to move it into this project"
                        >
                          <i className="project-fill" aria-hidden style={{ height: `${total ? (s.done / total) * 100 : 0}%` }} />
                          <ProjectIcon project={p} />
                          <h4>
                            {p.name}
                            {p.status === "archived" && <span className="chip">Archived</span>}
                          </h4>
                          <span className="project-counts">
                            <span>
                              <strong>{s.open}</strong> open
                            </span>
                            <span>{s.done} done</span>
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </section>
              );
            })}
          </div>
        )}
    </div>
  );
}

