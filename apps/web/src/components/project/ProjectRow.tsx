/** The active projects, to go from one to the next; a task dropped on one moves into it. */
import { useEffect, useRef, useState } from "react";
import { dropProps } from "../../lib/drop";
import { inRowOrder } from "../../lib/projectOrder";
import { projectHref } from "../../lib/projects";
import { useProjects } from "../../lib/queries";
import { cx } from "../../lib/util";

export function ProjectRow({ current }: { current: string }) {
  const { data: projects = [] } = useProjects();
  const [over, setOver] = useState<string | null>(null);
  const list = useRef<HTMLDivElement>(null);
  const row = inRowOrder(projects);
  useEffect(() => {
    // the one on screen is in sight, without moving the page
    const tabs = list.current;
    const here = tabs?.querySelector<HTMLElement>('[aria-current="page"]');
    if (tabs && here) tabs.scrollLeft = Math.max(0, here.offsetLeft - tabs.offsetLeft - (tabs.clientWidth - here.offsetWidth) / 2);
  }, [current, projects.length]);
  if (row.length < 2 && row[0]?.id === current) return null;
  return (
    <nav className="pp-switch" aria-label="Your projects">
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
