import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { api } from "../../../lib/api";
import { useDebounced, useProjects, useTrails } from "../../../lib/queries";
import { KindBadge } from "../../RoadmapParts";
import type { Draft } from "./model";

/** "Under": the epic or story the new tasks are filed under — none, one that exists, or a new one. */
export function UnderField({ draft, change }: { draft: Draft; change: (patch: Partial<Draft>) => void }) {
  const [q, setQ] = useState("");
  const term = useDebounced(q.trim(), 200);
  const { data: trails } = useTrails();
  const { data: projects = [] } = useProjects();
  const { under, parent } = draft;
  const { data: found = [] } = useQuery({
    queryKey: ["tasks", "under-search", term],
    queryFn: () => api.tasks({ kind: ["epic", "story"], ...(term ? { q: term } : {}), order: "newest", limit: 12 }),
    enabled: under === "found" && !parent,
  });
  const path = (id: string, title: string, project?: string | null) =>
    [projects.find((p) => p.id === project)?.name, ...(trails?.[id] ?? []).map((c) => c.title), title].filter(Boolean).join(" › ");
  return (
    <div className="bo-under">
      <div className="bo-fields">
        <label className="bo-field">
          <span>Under an epic or story</span>
          <select className="select" value={under} onChange={(e) => change({ under: e.target.value as Draft["under"] })}>
            <option value="">No</option>
            <option value="found">One that exists</option>
            <option value="new">A new one</option>
          </select>
        </label>
        {under === "new" && (
          <>
            <label className="bo-field short">
              <span>Kind</span>
              <select className="select" value={draft.newKind} onChange={(e) => change({ newKind: e.target.value as Draft["newKind"] })}>
                <option value="epic">Epic</option>
                <option value="story">Story</option>
              </select>
            </label>
            <label className="bo-field wide">
              <span>Its name</span>
              <input className="input" value={draft.newTitle} maxLength={200} onChange={(e) => change({ newTitle: e.target.value })} />
            </label>
          </>
        )}
      </div>
      {under === "found" &&
        (parent ? (
          <div className="bo-picked">
            <KindBadge kind={parent.kind} iconOnly />
            <span>{parent.path}</span>
            <button type="button" className="btn sm ghost" onClick={() => change({ parent: null })}>
              Change
            </button>
          </div>
        ) : (
          <>
            <input className="input" aria-label="Search for an epic or story" placeholder="Search epics and stories" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
            <ul className="bo-found" aria-label="Epics and stories">
              {found.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() =>
                      // in the plain "Tasks" case the tasks join the project of what they are filed under
                      change({ parent: { id: t.id, kind: t.kind, path: path(t.id, t.title, t.project_id) }, ...(draft.kind === "tasks" && t.project_id ? { project: t.project_id } : {}) })
                    }
                  >
                    <KindBadge kind={t.kind} iconOnly /> <span>{path(t.id, t.title, t.project_id)}</span>
                  </button>
                </li>
              ))}
              {found.length === 0 && <li className="faint">{term ? `No epic or story matches “${term}”.` : "There is no epic or story yet."}</li>}
            </ul>
          </>
        ))}
    </div>
  );
}
