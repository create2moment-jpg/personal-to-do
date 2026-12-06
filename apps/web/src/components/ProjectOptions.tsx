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
