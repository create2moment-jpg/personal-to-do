import { FolderKanban } from "lucide-react";
import { useAllProjects } from "../lib/queries";

/**
 * <option>s for a project <select>: active projects, then archived ones in their own group
 * (tasks keep an archived project, so they must stay findable by it). With `only`, just that
 * archived project is offered (the task sheet: show the task's own project, don't invite new ones).
 */
export function ProjectOptions({ only }: { only?: string | null }) {
  const { data = [] } = useAllProjects();
  const active = data.filter((p) => p.status !== "archived");
  const archived = data.filter((p) => p.status === "archived" && (only === undefined || p.id === only));
  return (
    <>
      {active.map((p) => (
        <option key={p.id} value={p.id}>
          {p.name}
        </option>
      ))}
      {archived.length > 0 && (
        <optgroup label="Archived">
          {archived.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name} (archived)
            </option>
          ))}
        </optgroup>
      )}
    </>
  );
}

/** The project of a meeting or call, as a form field. */
export function ProjectField({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  return (
    <label className="lc-field">
      <span>
        <FolderKanban size={14} /> Project
      </span>
      <select className="select" value={value} aria-label="Project" onChange={(e) => onChange(e.target.value)}>
        <option value="">No project</option>
        <ProjectOptions only={value || null} />
      </select>
    </label>
  );
}

/** The project's name where a meeting is listed. */
export function ProjectChip({ id }: { id: string | null | undefined }) {
  const { data = [] } = useAllProjects();
  const project = id ? data.find((p) => p.id === id) : undefined;
  if (!project) return null;
  return (
    <span className="chip" title="Project">
      <FolderKanban size={12} /> {project.name}
    </span>
  );
}
