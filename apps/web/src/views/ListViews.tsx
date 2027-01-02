import { AnimatePresence, motion, useReducedMotionConfig } from "framer-motion";
import { tryUndo, undoEach } from "../lib/tryUndo";
import { AlarmClock, ArrowRight, CalendarDays, CheckCheck, CheckSquare, Inbox, RotateCcw, Search, SunMedium, Trash2, UserRound } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { keepPreviousData, useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { ConfirmDialog } from "../components/ConfirmDialog";
import { DateField } from "../components/DateField";
import { EmptyState } from "../components/primitives";
import { ProjectOptions } from "../components/ProjectOptions";
import { TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { emptiedMessage } from "../lib/trashToast";
import { bulkMove, planTaskFor } from "../lib/bulk";
import { invalidateTasks, keys, useDebounced, useMoveTask, useProjectLookup, useTaskCount, useTasks, useToggleDone } from "../lib/queries";
import { isSubtask, type Task, type Today } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { dropProps } from "../lib/drop";
import { addDays, cx, formatMinutes, isoDay, relativeTime } from "../lib/util";
import "../styles/planning.css";
import { AddRow } from "./TodayView";
import { errorText } from "../lib/errors";

const notBack = (n: number) => `${n} ${n === 1 ? "task" : "tasks"} could not be put back`;

type Sort = "priority" | "due" | "newest";
const PRIORITY_GROUP: Record<number, string> = { 1: "P1 Urgent", 2: "P2 High", 3: "P3 Medium", 4: "No priority" };
const PAGE = 200;

export function BacklogView() {
  const ui = useUi();
  const qc = useQueryClient();
  const [filter, setFilter] = useState("");
  const [somebody, setSomebody] = useState(false);
  const [project, setProject] = useState("");
  const [sort, setSort] = useState<Sort>("priority");
  const [limit, setLimit] = useState(PAGE);
  const needle = useDebounced(filter.trim());
  // Filtering, sorting and paging happen on the server, so every backlog task is reachable.
  const where = { status: "backlog" as const, plannable: true, project_id: project || undefined, q: needle || undefined, with_somebody: somebody || undefined };
  const { data: tasks = [], isLoading } = useTasks({ ...where, order: sort, limit });
  const { data: total = tasks.length } = useTaskCount(where);
  const move = useMoveTask(isoDay());
  const toggleDone = useToggleDone();
  const projectById = useProjectLookup();
  const totalMins = tasks.reduce((s, t) => s + (t.estimate_minutes ?? 0), 0);
  // Select several tasks to schedule, re-prioritise, file or delete them together.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const chosen = tasks.filter((t) => picked.has(t.id));
  const lastPicked = useRef<string | null>(null);
  const stopSelecting = () => (setSelecting(false), setPicked(new Set()));
  // Picks hidden by the filter are kept (shown as "N hidden selected"); bulk actions only touch what you can see.
  const hidden = picked.size - chosen.length;
  const unpick = (ids: string[]) => setPicked((p) => new Set([...p].filter((x) => !ids.includes(x))));
  /** Toggle a row; with Shift, select (or clear) everything between it and the last row clicked. */
  const pick = (id: string, range = false) => {
    const anchor = lastPicked.current; // read now: React may run the updater later, after the anchor has moved on
    lastPicked.current = id;
    setPicked((p) => {
      const next = new Set(p);
      const ids = tasks.map((t) => t.id);
      const from = range && anchor ? ids.indexOf(anchor) : -1;
      if (from >= 0) {
        const [a, b] = [Math.min(from, ids.indexOf(id)), Math.max(from, ids.indexOf(id))];
        const on = !p.has(id);
        ids.slice(a, b + 1).forEach((x) => (on ? next.add(x) : next.delete(x)));
      } else if (p.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };
  const afterBulk = (job: Promise<unknown>) => {
    const ids = chosen.map((t) => t.id);
    void job.finally(() => unpick(ids));
  };

  /** Change one field on every chosen task; Undo puts the old values back. */
  const setField = async (changes: Partial<Task>, message: (n: number) => string) => {
    const targets = chosen;
    if (!targets.length) return;
    const keys = Object.keys(changes) as (keyof Task)[];
    const before = targets.map((t) => ({ id: t.id, prev: Object.fromEntries(keys.map((k) => [k, t[k]])) as Partial<Task> }));
    const res = await Promise.allSettled(targets.map((t) => api.updateTask(t.id, changes)));
    invalidateTasks(qc);
    const ok = before.filter((_, i) => res[i]!.status === "fulfilled");
    if (ok.length < targets.length) toast.error(`${targets.length - ok.length} of ${targets.length} tasks could not be changed`);
    if (!ok.length) return;
    toast.success(message(ok.length), {
      action: { label: "Undo", onClick: () => undoEach(ok, (b) => api.updateTask(b.id, b.prev), () => invalidateTasks(qc), notBack) },
    });
  };
  const removeChosen = async () => {
    const targets = chosen;
    const res = await Promise.allSettled(targets.map((t) => api.deleteTask(t.id)));
    const ok = targets.filter((_, i) => res[i]!.status === "fulfilled");
    invalidateTasks(qc);
    void qc.invalidateQueries({ queryKey: ["trash"] });
    unpick(targets.map((t) => t.id));
    if (!ok.length) return toast.error("Nothing could be deleted");
    toast(`Moved ${ok.length} ${ok.length === 1 ? "task" : "tasks"} to the trash`, {
      description: "Kept in the trash until you empty it — restore them below, under Recently deleted.",
      action: { label: "Undo", onClick: () => undoEach(ok, (t) => api.restoreTask(t.id), () => (invalidateTasks(qc), void qc.invalidateQueries({ queryKey: ["trash"] })), notBack) },
    });
  };

  // the estimate split by project, largest first; "" stands for tasks in no project
  const split = [...tasks.reduce((m, t) => {
    const s = m.get(t.project_id ?? "") ?? { minutes: 0, count: 0 };
    return m.set(t.project_id ?? "", { minutes: s.minutes + (t.estimate_minutes ?? 0), count: s.count + 1 });
  }, new Map<string, { minutes: number; count: number }>())].sort((a, b) => b[1].minutes - a[1].minutes);
  const clear = !isLoading && tasks.length === 0;

  const remove = async (t: Task) => {
    try {
      await api.deleteTask(t.id);
      invalidateTasks(qc);
      void qc.invalidateQueries({ queryKey: ["trash"] });
      toast(`Moved “${t.title}” to the trash`, {
        description: "Kept in the trash until you empty it — restore it below, under Recently deleted.",
        action: {
          label: "Undo",
          onClick: () =>
            tryUndo(() =>
              api.restoreTask(t.id).then(() => {
                invalidateTasks(qc);
                void qc.invalidateQueries({ queryKey: ["trash"] });
              }),
            ),
        },
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <div className="page backlog-page">
      <header className="page-head backlog-head">
        <div>
          <h1 className="page-title">Backlog</h1>
          <div className="page-sub">
            {total} uncommitted {total === 1 ? "task" : "tasks"}
            {needle || project || somebody ? " match" : ""}
            {tasks.length < total && `, showing ${tasks.length}`}. Commit work to a day when you’re ready to do it.
          </div>
        </div>
        {totalMins > 0 && (
          <div className="backlog-load">
            <div className="backlog-total">
              <strong>{formatMinutes(totalMins)}</strong>
              <span>estimated{tasks.length < total ? " in those shown" : ""}</span>
            </div>
            <div className="backlog-split" role="group" aria-label="Estimate by project">
              {split.map(([id, part]) => {
                const p = projectById.get(id);
                const style = { flexGrow: Math.max(part.minutes, 1), "--pc": p?.color ?? "var(--text-3)" } as React.CSSProperties;
                const words = (
                  <>
                    <i aria-hidden />
                    <span>{p?.name ?? "No project"}</span>
                    <small>{part.minutes ? formatMinutes(part.minutes) : "no estimate"}</small>
                  </>
                );
                const count = `${part.count} ${part.count === 1 ? "task" : "tasks"}`;
                return p ? (
                  <button
                    key={id}
                    style={style}
                    aria-pressed={project === id}
                    aria-label={project === id ? `Show all projects again, not only ${p.name}` : `Show ${p.name}, ${count}`}
                    title={`${p.name}: ${count}, ${formatMinutes(part.minutes)}`}
                    onClick={() => (setProject(project === id ? "" : id), setLimit(PAGE))}
                  >
                    {words}
                  </button>
                ) : (
                  <div key={id} style={style} title={`No project: ${count}, ${formatMinutes(part.minutes)}`}>
                    {words}
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </header>

      <div className="toolbar">
        <div className="search-input">
          <Search />
          <input className="input" placeholder="Filter by title or #tag" aria-label="Filter backlog" value={filter} onChange={(e) => (setFilter(e.target.value), setLimit(PAGE))} />
        </div>
        <select className="select" style={{ width: "auto" }} value={project} onChange={(e) => (setProject(e.target.value), setLimit(PAGE))} aria-label="Project">
          <option value="">All projects</option>
          <ProjectOptions />
        </select>
        <button className="filter-chip" aria-pressed={somebody} title="Only the tasks that are with somebody" onClick={() => (setSomebody(!somebody), setLimit(PAGE))}>
          <UserRound /> With somebody
        </button>
        <button className="btn" aria-pressed={selecting} onClick={() => (selecting ? stopSelecting() : setSelecting(true))}>
          <CheckSquare /> {selecting ? "Done selecting" : "Select"}
        </button>
        <div className="segmented" role="group" aria-label="Sort">
          {(["priority", "due", "newest"] as Sort[]).map((s) => (
            <button key={s} aria-pressed={sort === s} onClick={() => (setSort(s), setLimit(PAGE))}>
              {s[0]!.toUpperCase() + s.slice(1)}
            </button>
          ))}
        </div>
      </div>

      {selecting && (
        <div className="bulk-bar" role="toolbar" aria-label="Actions for selected tasks">
          <strong aria-live="polite">
            {chosen.length} selected{hidden > 0 && <span className="faint"> · {hidden} hidden selected</span>}
          </strong>
          <button className="btn sm ghost" onClick={() => setPicked((p) => (chosen.length === tasks.length ? new Set([...p].filter((id) => !tasks.some((t) => t.id === id))) : new Set([...p, ...tasks.map((t) => t.id)])))}>
            {chosen.length === tasks.length && tasks.length > 0 ? "Clear" : `Select all ${tasks.length} shown`}
          </button>
          <span className="faint shift-hint" style={{ fontSize: "0.8571rem" }}>Shift-click selects a range</span>
          <button className="btn sm" disabled={!chosen.length} onClick={() => afterBulk(bulkMove(chosen, (t) => api.moveTask(t.id, { scheduled_date: isoDay() }), (n) => `Planned ${n} for today`))}>
            <SunMedium /> Today
          </button>
          <button className="btn sm" disabled={!chosen.length} onClick={() => afterBulk(bulkMove(chosen, (t) => api.moveTask(t.id, { scheduled_date: addDays(isoDay(), 1) }), (n) => `Planned ${n} for tomorrow`))}>
            Tomorrow <ArrowRight />
          </button>
          <button className="btn sm" disabled={!chosen.length} onClick={() => afterBulk(bulkMove(chosen, (t) => api.moveTask(t.id, { status: "done" }), (n) => `Completed ${n} ${n === 1 ? "task" : "tasks"}`))}>
            <CheckCheck /> Complete
          </button>
          <select className="select" aria-label="Set priority" disabled={!chosen.length} value="" onChange={(e) => e.target.value && void setField({ priority: Number(e.target.value) as Task["priority"] }, (n) => `Priority set on ${n} ${n === 1 ? "task" : "tasks"}`)}>
            <option value="">Priority…</option>
            <option value="1">P1 · Urgent</option>
            <option value="2">P2 · High</option>
            <option value="3">P3 · Medium</option>
            <option value="4">P4 · None</option>
          </select>
          <select className="select" aria-label="Set project" disabled={!chosen.length} value="" onChange={(e) => e.target.value && void setField({ project_id: e.target.value === "none" ? null : e.target.value }, (n) => `Project set on ${n} ${n === 1 ? "task" : "tasks"}`)}>
            <option value="">Project…</option>
            <option value="none">No project</option>
            <ProjectOptions only={undefined} />
          </select>
          <div className="bulk-due" role="group" aria-label="Due date">
            <AlarmClock /> <span>Due</span>
            <DateField label="Set due date" value="" resetAfterCommit disabled={!chosen.length} onCommit={(v) => v && void setField({ due_date: v }, (n) => `Due date set on ${n} ${n === 1 ? "task" : "tasks"}`)} />
            <button className="btn sm ghost clear-due" disabled={!chosen.length} onClick={() => void setField({ due_date: null }, (n) => `Due date cleared on ${n} ${n === 1 ? "task" : "tasks"}`)}>
              Clear due date
            </button>
          </div>
          <button className="btn sm danger" disabled={!chosen.length} onClick={() => void removeChosen()}>
            <Trash2 /> Delete
          </button>
        </div>
      )}

      <div className="card list backlog-card">
        <AddRow placeholder="Add to backlog — press Enter" defaults={{ project_id: project || null }} />
        {/* one list of headings and rows side by side, so that a row that leaves can still fade */}
        <AnimatePresence initial={false}>
          {tasks.flatMap((t, i) => [
            sort === "priority" && tasks[i - 1]?.priority !== t.priority && (
              <h2 key={`p${t.priority}`} className={`backlog-group p${t.priority}`}>
                {PRIORITY_GROUP[t.priority]}
              </h2>
            ),
              <motion.div
                key={t.id}
                className={cx("list-row", selecting && "selecting", selecting && picked.has(t.id) && "picked")}
                style={{ "--pc": (t.project_id && projectById.get(t.project_id)?.color) || "transparent" } as object}
                layout
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0, x: 20 }}
                transition={{ duration: 0.16 }}
                // While selecting, a click anywhere on the row toggles it (Shift: a range) instead of opening the task.
                onClickCapture={(e) => {
                  if (!selecting) return;
                  // The checkbox handles its own click (a controlled box must not be preventDefault-ed).
                  if ((e.target as HTMLElement).closest("input.pick-box")) return;
                  e.preventDefault();
                  e.stopPropagation();
                  pick(t.id, e.shiftKey);
                }}
              >
                {selecting && (
                  <span className="row-pick">
                    <input type="checkbox" className="pick-box" checked={picked.has(t.id)} onChange={() => undefined} onClick={(e) => (e.stopPropagation(), pick(t.id, e.shiftKey))} aria-label={`Select ${t.title}`} />
                  </span>
                )}
                <TaskCard task={t} project={t.project_id ? projectById.get(t.project_id) : undefined} onOpen={selecting ? (id) => pick(id) : ui.openTask} onToggleDone={selecting ? undefined : toggleDone} onPlan={selecting ? undefined : planTaskFor} />
                {selecting ? null : (
                <div className="row-actions quiet-actions">
                  <button className="btn sm" onClick={() => move.mutate({ id: t.id, scheduled_date: isoDay() })}>
                    <SunMedium /> Today
                  </button>
                  <button className="btn sm ghost" onClick={() => move.mutate({ id: t.id, scheduled_date: addDays(isoDay(), 1) })}>
                    Tomorrow <ArrowRight />
                  </button>
                  <button className="btn icon sm ghost danger" aria-label={`Delete ${t.title}`} title="Move to the trash" onClick={() => void remove(t)}>
                    <Trash2 />
                  </button>
                </div>
                )}
              </motion.div>,
          ])}
        </AnimatePresence>
      </div>
      {clear && (
        <EmptyState
          icon={Inbox}
          title={needle || somebody ? "No matches" : "Backlog is clear"}
          action={
            needle || somebody ? undefined : (
              <button className="btn" onClick={() => document.querySelector<HTMLInputElement>(".backlog-card .add-row input")?.focus()}>
                Add a task
              </button>
            )
          }
        >
          {needle || somebody ? "Try a different filter." : "Nothing waiting. Capture something with C."}
        </EmptyState>
      )}
      {tasks.length < total && (
        <button className="btn show-more" onClick={() => setLimit((l) => l + PAGE)}>
          Show {Math.min(PAGE, total - tasks.length)} more ({tasks.length} of {total})
        </button>
      )}
      <RecentlyDeleted />
    </div>
  );
}

/** Deleted tasks stay here until you empty the trash; restore puts them (and their subtasks) back. */
function RecentlyDeleted() {
  const qc = useQueryClient();
  const [limit, setLimit] = useState(50);
  // one page, not the whole trash: it only grows now that nothing is removed by itself
  const { data } = useQuery({ queryKey: ["trash", limit], queryFn: () => api.trash(limit), placeholderData: keepPreviousData });
  const [forever, setForever] = useState<Task | null>(null);
  const [emptying, setEmptying] = useState(false);
  if (!data || data.roots === 0) return null;
  const top = data.items;
  const refresh = () => {
    invalidateTasks(qc);
    void qc.invalidateQueries({ queryKey: ["trash"] });
  };
  return (
    <details className="card panel trash-panel">
      <summary>
        <Trash2 size={14} /> Recently deleted · {data.roots}
        <span className="faint"> — kept until you empty the trash</span>
      </summary>
      {top.map((t) => (
        <div key={t.id} className="trash-row">
          <span className="trash-title">{t.title}</span>
          <span className="faint">{t.deleted_at ? relativeTime(t.deleted_at) : ""}</span>
          <button
            className="btn sm"
            aria-label={`Restore ${t.title}`}
            onClick={async () => {
              await api.restoreTask(t.id);
              refresh();
              toast.success("Restored", { description: t.title });
            }}
          >
            <RotateCcw /> Restore
          </button>
          <button className="btn sm ghost danger" aria-label={`Delete ${t.title} forever`} onClick={() => setForever(t)}>
            Delete forever
          </button>
        </div>
      ))}
      {top.length < data.roots && (
        <div className="trash-foot">
          <span className="faint">
            Showing {top.length} of {data.roots}
          </span>
          <button className="btn sm" onClick={() => setLimit((l) => l + 50)}>
            Show more
          </button>
        </div>
      )}
      <div className="trash-foot">
        <button className="btn sm ghost danger" onClick={() => setEmptying(true)}>
          <Trash2 /> Empty trash
        </button>
      </div>
      <ConfirmDialog
        open={forever !== null}
        title="Delete forever?"
        confirmLabel="Delete forever"
        onClose={() => setForever(null)}
        onConfirm={() => {
          if (!forever) return;
          api
            .purgeTask(forever.id, forever.deleted_at)
            .then(() => {
              refresh();
              toast.success("Deleted for good", { description: forever.title });
            })
            .catch((e: Error) => toast.error(e.message));
        }}
      >
        “{forever?.title}” and its subtasks will be removed for good. This can’t be undone.
      </ConfirmDialog>
      <ConfirmDialog
        open={emptying}
        title="Empty the trash?"
        confirmLabel="Empty trash"
        onClose={() => setEmptying(false)}
        onConfirm={() =>
          void api
            .emptyTrash(data.snapshot, data.total)
            .then((r) => {
              refresh();
              toast.success(emptiedMessage(r, "task", "tasks"));
            })
            .catch((e: Error) => {
              refresh();
              toast.error(e.message);
            })
        }
      >
        Everything in the trash ({data.total} {data.total === 1 ? "task" : "tasks"}, subtasks included) will be removed for good. This can’t be undone.
      </ConfirmDialog>
    </details>
  );
}

export function UpcomingView() {
  const ui = useUi();
  const today = isoDay();
  const days = Array.from({ length: 7 }, (_, i) => addDays(today, i + 1));
  const results = useQueries({ queries: days.map((d) => ({ queryKey: keys.today(d), queryFn: () => api.today(d) })) });
  const projectById = useProjectLookup();
  const toggleDone = useToggleDone();
  const still = useReducedMotionConfig();
  /** Top-level tasks due on `day` that are not already listed under it (planned elsewhere, or not planned). */
  const dueOnly = (day: string, data: Today | undefined): Task[] => {
    if (!data) return [];
    const listed = new Set(data.tasks.map((t) => t.id));
    return [...data.due_today_unscheduled, ...(data.due_elsewhere ?? [])].filter((t) => t.due_date === day && t.kind === "task" && !isSubtask(t) && !listed.has(t.id));
  };
  // a day asked for while the days above it still load is pushed away by them: bring it back as long as the focus is on it
  const arrived = results.filter((r) => r.data).length;
  const wanted = useRef<string | null>(null);
  useEffect(() => {
    const section = wanted.current ? document.getElementById(`day-${wanted.current}`) : null;
    if (section && section === document.activeElement) section.scrollIntoView({ block: "start" });
    if (arrived === days.length) wanted.current = null;
  }, [arrived, days.length]);
  const show = (d: string) => {
    const section = document.getElementById(`day-${d}`);
    if (arrived < days.length) wanted.current = d;
    section?.scrollIntoView({ behavior: still ? "auto" : "smooth", block: "start" });
    section?.focus({ preventScroll: true });
  };
  const week = days.map((d, i) => {
    const data = results[i]?.data;
    const tasks: Task[] = (data?.tasks ?? []).filter((t) => !isSubtask(t));
    const dueHere = dueOnly(d, data);
    const at = new Date(`${d}T12:00:00Z`);
    const part = (o: Intl.DateTimeFormatOptions) => at.toLocaleDateString(undefined, { ...o, timeZone: "UTC" });
    const dayOff = !!data?.time && data.time.work_minutes === 0;
    const planned = data?.capacity.planned_minutes ?? 0;
    const capacity = data?.capacity.capacity_minutes ?? 0;
    const over = !dayOff && !!data?.capacity.overcommitted;
    return {
      d,
      tasks,
      dueHere,
      dayOff,
      planned,
      over,
      weekday: d === addDays(today, 1) ? "Tomorrow" : part({ weekday: "long" }),
      short: part({ weekday: "short" }),
      number: part({ day: "numeric" }),
      date: part({ month: "short", day: "numeric" }),
      due: tasks.filter((t) => t.due_date === d && t.status !== "done").length + dueHere.length,
      meetings: data?.meetings.length ?? 0,
      capacity,
      load: capacity > 0 ? Math.min(1, planned / capacity) : planned > 0 ? 1 : 0,
      tone: dayOff ? "off" : over ? "over" : capacity > 0 && planned / capacity >= 0.8 ? "high" : "fine",
    };
  });
  const allEmpty = results.every((r, i) => r.data && r.data.tasks.length === 0 && dueOnly(days[i]!, r.data).length === 0);

  return (
    <div className="page upcoming-page">
      <header className="page-head">
        <div>
          <h1 className="page-title">Upcoming</h1>
          <div className="page-sub">The next seven days at a glance. Add directly to any day.</div>
        </div>
      </header>
      <div className="week-strip" role="group" aria-label="The next seven days">
        {week.map((w) => {
          const meetings = w.meetings > 0 ? `${w.meetings} ${w.meetings === 1 ? "meeting" : "meetings"}` : "";
          const planned = w.planned > 0 ? `${formatMinutes(w.planned)} planned` : "";
          const said = [w.dayOff ? "day off" : "", planned, meetings, w.due > 0 ? `${w.due} due` : ""].filter(Boolean).join(", ");
          return (
            <button key={w.d} className={cx("day-tile", w.tone)} aria-label={`${w.weekday} ${w.date}: ${said || "nothing yet"}`} onClick={() => show(w.d)}>
              <span className="day-short">{w.short}</span>
              <span className="day-number">{w.number}</span>
              <span className="day-facts">{meetings || (w.dayOff ? "Day off" : "No meetings")}</span>
              <span className="day-facts">
                {w.planned > 0 ? formatMinutes(w.planned) : "Free"}
                {w.due > 0 && <b>{w.due} due</b>}
              </span>
              <span className="day-load">
                <i style={{ width: `${Math.round(w.load * 100)}%` }} />
              </span>
            </button>
          );
        })}
      </div>
      {allEmpty && (
        <EmptyState icon={CalendarDays} title="A clear week ahead">
          Schedule work with <code>@tomorrow</code> or <code>@fri</code> in quick capture, or add it to a day below.
        </EmptyState>
      )}
      {week.map((w) => {
        const bare = w.tasks.length === 0 && w.dueHere.length === 0;
        const card = (t: Task, deadline: boolean, showSchedule?: boolean) => {
          const inner = <TaskCard key={t.id} task={t} project={t.project_id ? projectById.get(t.project_id) : undefined} onOpen={ui.openTask} onToggleDone={toggleDone} onPlan={planTaskFor} showSchedule={showSchedule} />;
          return deadline ? (
            <div key={t.id} className="upcoming-due">
              <span className="due-flag"><AlarmClock /> Due</span>
              {inner}
            </div>
          ) : (
            inner
          );
        };
        return (
          <DayDrop key={w.d} day={w.d} bare={bare}>
            <div className="day-side">
              <h3>{w.weekday}</h3>
              <span className="faint">{w.date}</span>
              {!bare && (
                <>
                  {w.meetings > 0 && <span className="faint">{w.meetings} {w.meetings === 1 ? "meeting" : "meetings"}</span>}
                  {w.planned > 0 && (
                    <span className={w.over ? "day-over" : "faint"}>
                      {formatMinutes(w.planned)} planned{!w.dayOff && w.capacity > 0 ? ` of ${formatMinutes(w.capacity)}` : ""}
                    </span>
                  )}
                  {w.due > 0 && <span className="day-due">{w.due} due</span>}
                  {w.dayOff && <span className="faint">Day off</span>}
                </>
              )}
            </div>
            <div className="day-main">
              {!bare && (
                <div className="card day-tasks">
                  {w.tasks.map((t) => card(t, t.due_date === w.d && t.status !== "done"))}
                  {w.dueHere.map((t) => card(t, true, true))}
                </div>
              )}
              <AddRow placeholder={`Add to ${w.weekday}`} defaults={{ scheduled_date: w.d }} />
            </div>
          </DayDrop>
        );
      })}
    </div>
  );
}

function DayDrop({ day, bare, children }: { day: string; bare: boolean; children: React.ReactNode }) {
  const [over, setOver] = useState(false);
  return (
    <section id={`day-${day}`} tabIndex={-1} className={cx("upcoming-day", bare && "bare", over && "drop-over-zone")} {...dropProps(`day:${day}`, setOver)}>
      {children}
    </section>
  );
}
