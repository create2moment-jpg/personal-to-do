/** All streams side by side (B-179): one column a project, from one call. Every line opens its own item. */
import { useQuery } from "@tanstack/react-query";
import { FolderKanban } from "lucide-react";
import type { ReactNode } from "react";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { projectHref } from "../../lib/projects";
import type { ProjectColumn } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { relativeTime } from "../../lib/util";
import { EmptyState } from "../primitives";
import { ProjectIcon } from "./ProjectIcon";
import "../../styles/project-side.css";

const DAY = 86_400_000;

/** "active 2h ago", and from two days on how long it has been quiet. */
export function activityText(at: string | null, now = Date.now()): string {
  if (!at) return "nothing yet";
  const days = Math.floor((now - new Date(at).getTime()) / DAY);
  return days >= 2 ? `nothing for ${days} days` : `active ${relativeTime(at)}`;
}

export function SideBySide() {
  // under "project-page": whatever changes a project's page changes this too
  const q = useQuery({ queryKey: ["project-page", "side-by-side"], queryFn: api.projectsSideBySide, staleTime: 0 });
  if (!q.data) return <div aria-busy={!q.isError}>{q.isError && <p className="faint">The projects could not be read: {errorText(q.error)}</p>}</div>;
  if (!q.data.length)
    return (
      <EmptyState icon={FolderKanban} title="No projects yet">
        Each project gets a column here.
      </EmptyState>
    );
  return (
    <div className="pp-sbs-frame">
      <div className="pp-sbs">
        {q.data.map((c) => (
          <Column key={c.project.id} column={c} />
        ))}
      </div>
    </div>
  );
}

function Column({ column }: { column: ProjectColumn }) {
  const ui = useUi();
  const p = column.project;
  const href = projectHref(p.id);
  const group = (title: string, tone: string, tasks: ProjectColumn["blocked"], total: number): ReactNode =>
    total > 0 && (
      <div className={`pp-group ${tone}`} role="group" aria-label={title}>
        <h3>
          {title} <span className="faint">{total}</span>
        </h3>
        <ul>
          {tasks.map((t) => (
            <li key={t.id}>
              <button type="button" className="pp-sbs-task" onClick={() => ui.openTask(t.id)}>
                <span>{t.title}</span>
                {t.waits_for.length > 0 && <small>Waits for {t.waits_for.map((w) => `“${w}”`).join(", ")}</small>}
              </button>
            </li>
          ))}
        </ul>
        {total > tasks.length && (
          <a className="pp-sbs-more" href={href}>
            {total - tasks.length} more
          </a>
        )}
      </div>
    );
  return (
    <section className="card pp-sbs-col" aria-label={p.name} style={{ "--project": p.color ?? "#64748b" } as React.CSSProperties}>
      <header>
        <ProjectIcon project={p} />
        <div>
          <h2>
            <a href={href}>{p.name}</a>
          </h2>
          <div className="pp-sbs-when">{activityText(column.last_activity)}</div>
        </div>
      </header>
      {p.next_step && (
        <a className="pp-sbs-next" href={href}>
          <small>Next step</small>
          <span>{p.next_step}</span>
        </a>
      )}
      {group("In progress", "in_progress", column.in_progress, column.in_progress_total)}
      {group("Blocked", "blocked", column.blocked, column.blocked_total)}
    </section>
  );
}
