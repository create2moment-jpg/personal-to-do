/** The active projects, to go from one to the next; a task dropped on one moves into it. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { dropProps } from "../../lib/drop";
import { keyHint, pressed, useKeymap } from "../../lib/keymap";
import { openProject, projectHref } from "../../lib/projects";
import { keys, useProjects } from "../../lib/queries";
import type { Project } from "../../lib/types";
import { cx } from "../../lib/util";

export function ProjectRow({ current: project }: { current: Project }) {
  const current = project.id;
  const qc = useQueryClient();
  const { data: row = [] } = useProjects(); // by name: each keeps its place
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // the one on screen is in sight, without moving the page
    const tabs = list.current;
    const here = tabs?.querySelector<HTMLElement>('[aria-current="page"]');
    if (tabs && here) tabs.scrollLeft = Math.max(0, here.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - here.offsetWidth) / 2);
  }, [current, row.length]);
  useKeymap();
  // the page reads its project again on coming back; when that shows another name, the row is read again too
  const shown = `${project.name}\n${project.emoji}\n${project.color}\n${project.status}`;
  useEffect(() => void qc.invalidateQueries({ queryKey: keys.projects }), [qc, current, shown]);
  // to the previous and the next one; only here, so only while a project's page is open
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const step = pressed(e, "project.next") ? 1 : pressed(e, "project.previous") ? -1 : 0;
      if (!step || e.defaultPrevented || document.querySelector('[role="dialog"], [role="menu"]')) return;
      const at = row.findIndex((p) => p.id === current);
      const to = row[at < 0 ? (step > 0 ? 0 : row.length - 1) : (at + step + row.length) % row.length];
      if (!to || to.id === current) return;
      e.preventDefault();
      openProject(to.id);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [row, current]);
  if (row.length < 2 && row[0]?.id === current) return null;
  return (
    <nav className="pp-switch" aria-label="Your projects" title={`Previous project${keyHint("project.previous")}, next${keyHint("project.next")}`}>
      <a className="pp-all" href="#/projects">
        All projects
      </a>
      <div ref={list} className="pp-tabs">
      {row.map((p) => (
        <a
          key={p.id}
          href={projectHref(p.id)}
          className={cx("pp-tab", over === p.id && "drop-over-zone")}
          aria-current={p.id === current ? "page" : undefined}
          {...dropProps(`project:${p.id}`, (o) => setOver(o ? p.id : null))}
        >
          {p.emoji ? <span aria-hidden>{p.emoji}</span> : <span className="dot" style={{ background: p.color ?? "var(--text-3)" }} />}
          <span>{p.name}</span>
        </a>
      ))}
      </div>
    </nav>
  );
}
