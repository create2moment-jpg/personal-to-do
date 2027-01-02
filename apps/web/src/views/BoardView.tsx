import {
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQueryClient } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import { ListChecks, Search, UserRound } from "lucide-react";
import { type ReactNode, useMemo, useState } from "react";
import "../styles/planning.css";
import { errorText } from "../lib/errors";
import { toast } from "sonner";
import { ProjectOptions } from "../components/ProjectOptions";
import { SortableTaskCard, TaskCard } from "../components/TaskCard";
import { StatusDot } from "../components/primitives";
import { api } from "../lib/api";
import { announceMove } from "../lib/bulk";
import { columnCoordinates, dragAccessibility, inputAwareCollision, refocusCard } from "../lib/dnd";
import { dropOutsideBoard } from "../lib/drop";
import { invalidateTasks, useDebounced, useProjectLookup, useSettings, useTaskCount, useTasks, useToggleDone } from "../lib/queries";
import { STATUS_LABEL, type Task, type TaskStatus } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx, formatMinutes, friendlyDate, positionBetween } from "../lib/util";
import { AddRow } from "./TodayView";

const COLUMNS: { status: TaskStatus; label: string; empty: string }[] = [
  { status: "backlog", label: "Backlog", empty: "Nothing waiting to be planned" },
  { status: "planned", label: "Planned", empty: "Drag work here to plan it" },
  { status: "in_progress", label: "In progress", empty: "Nothing started" },
  { status: "blocked", label: "Blocked", empty: "Nothing waiting. Nice." },
  { status: "done", label: "Completed", empty: "Nothing completed in this period" },
];
const LOAD = 600; // tasks fetched per column; the rest is reachable through the filter
const SHOW = 150; // cards drawn per column until "Show more"
const DONE_RANGES: [string, number | null][] = [
  ["7 days", 7],
  ["30 days", 30],
  ["All", null],
];

/** Every task by state — not only today's — with drag and drop between states. */
const DRAG_A11Y = dragAccessibility((id) => STATUS_LABEL[id as TaskStatus] ?? id);

export function BoardView() {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: settings } = useSettings();
  const [q, setQ] = useState("");
  const [project, setProject] = useState("");
  const [somebody, setSomebody] = useState(false);
  const [doneDays, setDoneDays] = useState<number | null>(7);
  // Search, project and the completed range are applied by the server, so no column is cut off
  // at an arbitrary size; the counts in the headers are the true totals.
  const needle = useDebounced(q.trim());
  const doneSince = useMemo(() => {
    if (!doneDays) return undefined;
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return new Date(d.getTime() - doneDays * 86_400_000).toISOString();
  }, [doneDays]);
  const base = { plannable: true, project_id: project || undefined, q: needle || undefined, with_somebody: somebody || undefined };
  const spec: Record<TaskStatus, Parameters<typeof useTasks>[0]> = {
    backlog: { ...base, status: "backlog", order: "priority", limit: LOAD },
    planned: { ...base, status: "planned", limit: LOAD },
    in_progress: { ...base, status: "in_progress", limit: LOAD },
    blocked: { ...base, status: "blocked", limit: LOAD },
    done: { ...base, status: "done", completed_since: doneSince, limit: LOAD },
  };
  const countOf = (status: TaskStatus) => ({ ...spec[status], limit: undefined, order: undefined });
  const lists: Record<TaskStatus, Task[] | undefined> = {
    backlog: useTasks(spec.backlog).data,
    planned: useTasks(spec.planned).data,
    in_progress: useTasks(spec.in_progress).data,
    blocked: useTasks(spec.blocked).data,
    done: useTasks(spec.done).data,
  };
  const totals: Record<TaskStatus, number | undefined> = {
    backlog: useTaskCount(countOf("backlog")).data,
    planned: useTaskCount(countOf("planned")).data,
    in_progress: useTaskCount(countOf("in_progress")).data,
    blocked: useTaskCount(countOf("blocked")).data,
    done: useTaskCount(countOf("done")).data,
  };
  const toggleDone = useToggleDone();
  const [shown, setShown] = useState<Record<string, number>>({});
  const [optimistic, setOptimistic] = useState<Record<string, { status: TaskStatus; position: number }>>({});
  const [active, setActive] = useState<Task | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const [collision] = useState(inputAwareCollision);
  const projectById = useProjectLookup();
  const fallback = settings?.default_task_minutes ?? 30;

  const columns = useMemo(() => {
    const all = Object.values(lists).flatMap((l) => l ?? []);
    const out = Object.fromEntries(COLUMNS.map((c) => [c.status, [] as Task[]])) as Record<TaskStatus, Task[]>;
    for (const raw of all) {
      const o = optimistic[raw.id];
      const t = o ? { ...raw, ...o } : raw;
      out[t.status].push(t);
    }
    for (const c of COLUMNS) {
      out[c.status].sort((a, b) =>
        c.status === "done" ? (b.completed_at ?? "").localeCompare(a.completed_at ?? "") : c.status === "backlog" ? a.priority - b.priority || a.position - b.position : (a.scheduled_date ?? "").localeCompare(b.scheduled_date ?? "") || a.position - b.position,
      );
    }
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lists.backlog, lists.planned, lists.in_progress, lists.blocked, lists.done, optimistic]);

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnCoordinates(() => COLUMNS.map((c) => c.status)), keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );
  const containerOf = (id: string): TaskStatus | undefined =>
    COLUMNS.some((c) => c.status === id) ? (id as TaskStatus) : COLUMNS.find((c) => columns[c.status].some((t) => t.id === id))?.status;

  const onDragStart = (e: DragStartEvent) => {
    collision.track(e.activatorEvent);
    setActive((e.active.data.current?.task as Task) ?? null);
  };
  const onDragOver = (e: DragOverEvent) => setOver(e.over ? (containerOf(String(e.over.id)) ?? null) : null);
  const onDragEnd = async (e: DragEndEvent) => {
    setActive(null);
    setOver(null);
    if (dropOutsideBoard(e) || !e.over) return;
    const id = String(e.active.id);
    const from = containerOf(id);
    const to = containerOf(String(e.over.id));
    if (!from || !to) return;
    const before = e.active.data.current?.task as Task | undefined;
    const list = columns[to].filter((t) => t.id !== id);
    let index = list.findIndex((t) => t.id === e.over!.id);
    if (index === -1) index = list.length;
    const position = positionBetween(list[index - 1]?.position, list[index]?.position);
    if (from === to && to !== "backlog") return; // other columns are ordered by day
    setOptimistic((o) => ({ ...o, [id]: { status: to, position } }));
    if (collision.wasKeyboard()) refocusCard(id); // the card remounts in its new column; keep the keyboard on it
    try {
      const moved = await api.moveTask(id, { status: to, position });
      // Any drop that changes the state says so, and can be undone.
      if (from !== to && before) {
        const where = from === "backlog" && moved.scheduled_date ? ` (planned for ${friendlyDate(moved.scheduled_date)})` : "";
        announceMove(before, to === "done" ? "Completed" : `Moved to ${COLUMNS.find((c) => c.status === to)!.label}${where}`);
      }
    } catch (err) {
      toast.error(errorText(err));
    } finally {
      await invalidateTasks(qc);
      setOptimistic((o) => {
        const { [id]: _, ...rest } = o;
        return rest;
      });
    }
  };

  const loading = Object.values(lists).some((l) => l === undefined);
  return (
    <div className="page wide board-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Task board</h1>
          <div className="page-sub">All your work by state — drag a card to move it. Click a card’s time to change it.</div>
        </div>
        <div className="board-tools">
          <button className="btn sm" onClick={() => ui.openChecklists()} title="Reusable checklists">
            <ListChecks /> Checklists
          </button>
          <div className="search-input">
            <Search />
            <input className="input" placeholder="Filter tasks" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter tasks" />
          </div>
          <select className="select" value={project} onChange={(e) => setProject(e.target.value)} aria-label="Project">
            <option value="">All projects</option>
            <ProjectOptions />
          </select>
          <button className="filter-chip" aria-pressed={somebody} title="Only the tasks that are with somebody" onClick={() => setSomebody(!somebody)}>
            <UserRound /> With somebody
          </button>
        </div>
      </header>

      <DndContext sensors={sensors} accessibility={DRAG_A11Y} collisionDetection={collision.detect} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={(e) => void onDragEnd(e)} onDragCancel={() => setActive(null)}>
        <div className="all-board">
          {COLUMNS.map(({ status, label, empty }) => {
            const tasks = columns[status];
            const total = Math.max(totals[status] ?? tasks.length, tasks.length);
            const limit = shown[status] ?? SHOW;
            const mins = tasks.reduce((s, t) => s + (t.estimate_minutes ?? (status === "done" ? 0 : fallback)), 0);
            return (
              <Column key={status} id={status} label={label} active={over === status && active?.status !== status}>
                <div className="column-head">
                  <StatusDot status={status} /> {label} <span className="count">{total}</span>
                  {mins > 0 && <span className="mins" title={status === "done" ? "Estimated time of completed work" : "Estimated time (tasks without an estimate use your default)"}>{formatMinutes(mins)}</span>}
                </div>
                {status === "done" && (
                  <div className="segmented done-range" role="group" aria-label="Completed in">
                    {DONE_RANGES.map(([l, d]) => (
                      <button key={l} aria-pressed={doneDays === d} onClick={() => setDoneDays(d)}>
                        {l}
                      </button>
                    ))}
                  </div>
                )}
                <SortableContext id={status} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  <AnimatePresence initial={false}>
                    {tasks.slice(0, limit).map((t, i) => (
                      <motion.div key={t.id} layout="position" layoutDependency={`${status}:${i}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.18 }}>
                        <SortableTaskCard containerId={status} task={t} project={t.project_id ? projectById.get(t.project_id) : undefined} onOpen={ui.openTask} showSchedule={status !== "backlog"} onToggleDone={toggleDone} />
                      </motion.div>
                    ))}
                  </AnimatePresence>
                </SortableContext>
                {tasks.length > limit && (
                  <button className="btn sm ghost show-more" onClick={() => setShown((m) => ({ ...m, [status]: limit + SHOW }))}>
                    Show {Math.min(SHOW, tasks.length - limit)} more
                  </button>
                )}
                {tasks.length <= limit && total > tasks.length && <div className="column-empty">+{total - tasks.length} more not loaded — narrow with the filter</div>}
                {!loading && tasks.length === 0 && <div className="column-empty">{empty}</div>}
                {status === "backlog" && <AddRow placeholder="Add to backlog (~1h)" defaults={{ project_id: project || null }} />}
              </Column>
            );
          })}
        </div>
        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
          {active && <TaskCard task={active} overlay onOpen={() => {}} project={active.project_id ? projectById.get(active.project_id) : undefined} />}
        </DragOverlay>
      </DndContext>
    </div>
  );
}

function Column({ id, label, active, children }: { id: string; label: string; active: boolean; children: ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data: { container: id } });
  return (
    <section ref={setNodeRef} className={cx("column", active && "drop-active")} aria-label={label} data-status={id}>
      {children}
    </section>
  );
}
