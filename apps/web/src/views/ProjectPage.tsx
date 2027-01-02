/**
 * One project's page (B-179): where was I, what is next, what waits for somebody. Everything on it comes from one call
 * and every line opens its own item; nothing is kept here a second time, except the owner's own "next step" line.
 */
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { CheckSquare, ChevronRight, FolderKanban, LayoutDashboard, Lock, MoreHorizontal, NotebookPen, Plus } from "lucide-react";
import { type ReactNode, useLayoutEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { Activity, hasActivity } from "../components/project/Activity";
import { Meetings, People } from "../components/project/Meetings";
import { ProjectIcon } from "../components/project/ProjectIcon";
import { ProjectMenu, useProjectSave } from "../components/project/ProjectMenu";
import { ProjectRow } from "../components/project/ProjectRow";
import { EmptyState } from "../components/primitives";
import { TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { planTaskFor } from "../lib/bulk";
import { errorText } from "../lib/errors";
import { errorStatus } from "../lib/fieldSaver";
import { invalidateTasks, useToggleDone } from "../lib/queries";
import type { ProjectPage as Page, Task, TaskStatus } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { useKeptField } from "../lib/useKeptField";
import { relativeTime } from "../lib/util";
import { AddRow } from "./today/parts";
import "../styles/planning.css";
import "../styles/week.css";
import "../styles/project-page.css";

export function ProjectPage({ id }: { id: string }) {
  const [allNext, setAllNext] = useState(false);
  // always read again when the page is opened: it is where one comes back to
  const q = useQuery({ queryKey: ["project-page", id, allNext], queryFn: () => api.projectPage(id, allNext), staleTime: 0, placeholderData: keepPreviousData });
  if (errorStatus(q.error) === 404)
    return (
      <div className="page">
        <EmptyState icon={FolderKanban} title="This project does not exist">
          It may have been deleted. <a href="#/projects">All projects</a>
        </EmptyState>
      </div>
    );
  if (!q.data)
    return (
      <div className="page" aria-busy={!q.isError}>
        {q.isError && <p className="faint">The project could not be read: {errorText(q.error)}</p>}
      </div>
    );
  return <Loaded page={q.data} allNext={allNext} setAllNext={setAllNext} />;
}

const WHAT = { added: "Added", edited: "Edited", done: "Done" } as const;
const ICON = { task: CheckSquare, note: NotebookPen, board: LayoutDashboard };

function Loaded({ page, allNext, setAllNext }: { page: Page; allNext: boolean; setAllNext: (v: boolean) => void }) {
  const ui = useUi();
  const qc = useQueryClient();
  const project = page.project;
  const [menu, setMenu] = useState(false);
  const [adding, setAdding] = useState(false);
  const [gone, setGone] = useState(false);
  const { setArchived } = useProjectSave(project);
  const color = project.color ?? "#64748b";
  const total = page.open + page.done;
  const hasFiles = page.notes_total + page.boards_total > 0;
  const hasMeetings = page.meetings_next.length + page.meetings_last.length + page.people.length > 0;
  const hasLeft = page.recent.length > 0 || hasMeetings;
  const empty = !hasFiles && total === 0 && !hasLeft && !hasActivity(page.weeks);
  const open = (kind: "task" | "note" | "board", id: string) => (kind === "task" ? ui.openTask(id) : ui.navigate(kind === "note" ? "notes" : "boards", id));

  const newNote = async () => {
    try {
      const note = await api.createNote({ title: "", kind: "general", home: "project", project_id: project.id });
      void qc.invalidateQueries({ queryKey: ["notes"] });
      ui.navigate("notes", note.id);
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const newBoard = async () => {
    try {
      const board = await api.createBoard({ title: "Untitled board", project_id: project.id });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      ui.navigate("boards", board.id);
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  if (gone) return null;
  return (
    <section className="page pp-page" aria-label={`Project ${project.name}`} style={{ "--project": color } as React.CSSProperties}>
      <ProjectRow current={project} />
      <header className={`pp-head${project.status === "archived" ? " archived" : ""}`}>
        {/* the tile of the Projects page: its colour, filled from the bottom with the share that is done */}
        {project.status !== "archived" && <i className="pp-fill" aria-hidden style={{ height: `${total ? (page.done / total) * 100 : 0}%` }} />}
        <ProjectIcon project={project} className="pp-icon" />
        <div className="pp-title">
          <h1 className="page-title">{project.name}</h1>
          <div className="pp-meta">
            {project.area && <span>{project.area}</span>}
            <span className="chip">{project.kind === "ongoing" ? "Ongoing" : "Has an end"}</span>
            {project.kind === "outcome" && total === 0 ? (
              <span>No tasks yet</span>
            ) : project.kind === "outcome" ? (
              <span className="pp-progress">
                <span className="project-bar" role="progressbar" aria-label="Tasks done" aria-valuemin={0} aria-valuemax={total} aria-valuenow={page.done}>
                  <i style={{ width: `${total ? (page.done / total) * 100 : 0}%`, background: color }} />
                </span>
                {page.done} of {total} done
              </span>
            ) : (
              <span>
                {page.done_week} {page.done_week === 1 ? "task" : "tasks"} done in 7 days
                {page.recent[0] && ` · last activity ${relativeTime(page.recent[0].at)}`}
              </span>
            )}
            {project.status === "archived" && (
              <>
                <span className="chip">Archived</span>
                <button type="button" className="btn sm" onClick={() => void setArchived(false)}>
                  Unarchive
                </button>
              </>
            )}
          </div>
        </div>
        <div className="pp-actions">
          <button type="button" className="btn" onClick={() => void newNote()}>
            <NotebookPen /> New note
          </button>
          <button type="button" className="btn" onClick={() => void newBoard()}>
            <LayoutDashboard /> New board
          </button>
          <button type="button" className="btn icon" aria-label="Project menu" aria-haspopup="dialog" title="Name, colour, area, kind, archive, delete" onClick={() => setMenu(true)}>
            <MoreHorizontal />
          </button>
        </div>
      </header>

      <NextStep id={project.id} text={project.next_step} />

      {empty && !adding ? (
        <div className="pp-empty">
          <p>Nothing here yet. Start with the first thing to do; notes and boards filed here show up too.</p>
          <button type="button" className="btn primary" onClick={() => setAdding(true)}>
            <Plus /> Add the first task
          </button>
        </div>
      ) : (
        <div className={`pp-grid${hasLeft ? "" : " no-left"}${hasFiles ? "" : " no-files"}`}>
          {hasLeft && (
            <div className="pp-side">
              {page.recent.length > 0 && (
                <Card title="Where I left off" className="pp-left">
                  <ul className="pp-rows">
                    {page.recent.map((r) => {
                      const Icon = ICON[r.kind];
                      return (
                        <Row key={`${r.kind}:${r.id}`} icon={r.locked ? <Lock aria-label="Locked" /> : <Icon />} title={r.title || "Untitled"} sub={`${WHAT[r.what]} ${relativeTime(r.at)}`} onClick={() => open(r.kind, r.id)} />
                      );
                    })}
                  </ul>
                </Card>
              )}
              {page.meetings_next.length + page.meetings_last.length > 0 && (
                <div className="pp-met">
                  <Meetings next={page.meetings_next} last={page.meetings_last} />
                </div>
              )}
            </div>
          )}
          <People people={page.people} total={page.people_total} />
          <Now page={page} allNext={allNext} setAllNext={setAllNext} autoFocus={adding} />
          {hasFiles && (
            <div className="pp-files">
              <Files title="Notes" kind="note" items={page.notes} total={page.notes_total} onOpen={open} />
              <Files title="Boards" kind="board" items={page.boards} total={page.boards_total} onOpen={open} />
            </div>
          )}
        </div>
      )}
      <Activity key={page.project.id} page={page} />
      <ProjectMenu
        open={menu}
        onClose={() => setMenu(false)}
        project={project}
        filedBoards={page.boards_total}
        onDeleted={() => {
          setGone(true); // before the page asks for itself again and finds nothing
          ui.navigate("projects");
        }}
      />
    </section>
  );
}

/** The one line of the owner's own, saved while typing. A box that grows: a long line is read whole. */
function NextStep({ id, text }: { id: string; text: string }) {
  const field = useKeptField("project.next_step", id, text);
  const box = useRef<HTMLTextAreaElement | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    const fit = () => {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    };
    fit();
    let width = el.clientWidth;
    const ro = new ResizeObserver(() => el.clientWidth !== width && ((width = el.clientWidth), fit()));
    ro.observe(el);
    return () => ro.disconnect();
  }, [field.value]);
  return (
    <div className="card pp-next">
      <label htmlFor="pp-next-step">Next step</label>
      <textarea
        id="pp-next-step"
        ref={(el) => {
          box.current = el;
          field.ref(el);
        }}
        rows={1}
        maxLength={500}
        value={field.value}
        placeholder="What to do next, in one line"
        onChange={(e) => field.change(e.target.value.replace(/[\r\n]+/g, " "))}
        onBlur={() => void field.flush()}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            e.currentTarget.blur();
          }
        }}
      />
    </div>
  );
}

function Card({ title, count, className, children, action }: { title: string; count?: number; className?: string; children: ReactNode; action?: ReactNode }) {
  return (
    <section className={`card pp-card ${className ?? ""}`} aria-label={title}>
      <header>
        <h2>{title}</h2>
        {count !== undefined && <span className="faint">{count}</span>}
        {action}
      </header>
      {children}
    </section>
  );
}

function Row({ icon, title, sub, onClick }: { icon: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className="pp-row" onClick={onClick}>
        <span className="pp-row-icon">{icon}</span>
        <span className="pp-row-title">{title}</span>
        <span className="pp-row-sub">{sub}</span>
      </button>
    </li>
  );
}

function Files({ title, kind, items, total, onOpen }: { title: string; kind: "note" | "board"; items: Page["notes"]; total: number; onOpen: (kind: "note" | "board", id: string) => void }) {
  const ui = useUi();
  if (!total) return null;
  const Icon = ICON[kind];
  return (
    <Card title={title} count={total}>
      <ul className="pp-rows">
        {items.map((n) => (
          <Row key={n.id} icon={n.locked ? <Lock aria-label="Locked" /> : n.emoji ? <span aria-hidden>{n.emoji}</span> : <Icon />} title={n.title || "Untitled"} sub={relativeTime(n.updated_at)} onClick={() => onOpen(kind, n.id)} />
        ))}
      </ul>
      {total > items.length && (
        <button type="button" className="btn sm ghost pp-more" onClick={() => ui.navigate(kind === "note" ? "notes" : "boards")}>
          {total - items.length} more in {title}
        </button>
      )}
    </Card>
  );
}

function Now({ page, allNext, setAllNext, autoFocus }: { page: Page; allNext: boolean; setAllNext: (v: boolean) => void; autoFocus: boolean }) {
  const ui = useUi();
  const qc = useQueryClient();
  const toggleDone = useToggleDone();
  // a card that changes its group is drawn anew: whoever moved it by keyboard stays on it
  const stay = useRef<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!stay.current || document.activeElement !== document.body) return;
    const at = box.current?.querySelector<HTMLElement>(`[data-task-id="${stay.current}"]`) ?? box.current?.querySelector<HTMLElement>(".pp-done-line");
    at?.focus();
    stay.current = null;
  }, [page]);
  const keep = (t: Task) => void (stay.current = box.current?.contains(document.activeElement) ? t.id : null);
  const toggle = (t: Task) => (keep(t), toggleDone(t));
  const setStatus = (t: Task, status: TaskStatus) => {
    keep(t);
    if (status === "done") return toggleDone(t);
    api
      .moveTask(t.id, { status })
      .then(() => invalidateTasks(qc))
      .catch((e) => toast.error(errorText(e)));
  };
  const card = (t: Task, foot?: ReactNode) => <TaskCard key={t.id} task={t} onOpen={ui.openTask} onToggleDone={toggle} onSetStatus={setStatus} onPlan={planTaskFor} showSchedule foot={foot} />;
  const nothing = page.open === 0;
  const [showDone, setShowDone] = useState(false);
  return (
    <Card title="Now" className="pp-now">
      <div ref={box}>
      <AddRow placeholder="Add a task to this project" defaults={{ project_id: page.project.id }} autoFocus={autoFocus} />
      {nothing && <p className="faint pp-none">Nothing open.</p>}
      <Group title="In progress" tone="in_progress" total={page.in_progress_total} shown={page.in_progress.length}>
        {page.in_progress.map((t) => card(t))}
      </Group>
      <Group title="Blocked" tone="blocked" total={page.blocked_total} shown={page.blocked.length}>
        {page.blocked.map(({ task, waits_for }) =>
          card(task, waits_for.length > 0 ? <div className="pp-waits">Waits for {waits_for.map((w) => `“${w}”`).join(", ")}</div> : null),
        )}
      </Group>
      <Group title="Next" tone="next" total={page.next_total} shown={page.next.length}>
        {page.next.map((t) => card(t))}
        {(page.next_total > page.next.length || (allNext && page.next_total > 5)) && (
          <button type="button" className="btn sm ghost pp-more" onClick={() => setAllNext(!allNext)}>
            {allNext ? "Show fewer" : `Show all ${page.next_total}`}
          </button>
        )}
      </Group>
      {page.done > 0 && (
        <div className="pp-done">
          <button type="button" className="pp-done-line" aria-expanded={showDone} onClick={() => setShowDone(!showDone)}>
            <ChevronRight aria-hidden /> Done {page.done}
          </button>
          {showDone && (
            <div className="list" role="group" aria-label="Done">
              {page.done_latest.map((t) => card(t))}
              {page.done > page.done_latest.length && <small className="faint">The latest {page.done_latest.length} of {page.done}.</small>}
            </div>
          )}
        </div>
      )}
      </div>
    </Card>
  );
}

function Group({ title, tone, total, shown, children }: { title: string; tone: string; total: number; shown: number; children: ReactNode }) {
  if (!total) return null;
  return (
    <div className={`pp-group ${tone}`} role="group" aria-label={title}>
      <h3>
        {title} <span className="faint">{total}</span>
        {shown < total && tone !== "next" && <span className="faint"> · showing {shown}</span>}
      </h3>
      <div className="list">{children}</div>
    </div>
  );
}
