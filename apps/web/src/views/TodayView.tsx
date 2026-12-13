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
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  ArrowRight,
  BookOpen,
  CalendarClock,
  CalendarPlus,
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  CircleCheckBig,
  Gauge,
  Inbox,
  MoonStar,
  Phone,
  Plus,
  Sparkles,
  Wand2,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DayTimeline } from "../components/DayTimeline";
import { MeetingRow } from "../components/meetings";
import { Kbd, ProgressRing, StatusDot } from "../components/primitives";
import { SortableTaskCard, TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { useCurrentDay } from "../lib/dayClock";
import { announceMove, bulkMove } from "../lib/bulk";
import { plural, undoRollOver } from "../lib/rollover";
import { celebrate } from "../lib/celebrate";
import { columnCoordinates, dragAccessibility, inputAwareCollision, refocusCard } from "../lib/dnd";
import { dropOutsideBoard } from "../lib/drop";
import { invalidateTasks, queryClient, useMoveTask, useProjectLookup, useSettings, useTaskCount, useTasks, useToday } from "../lib/queries";
import { useAutosave } from "../lib/autosave";
import { type AddDefaults, quickAdd, whereItWent } from "../lib/quickAdd";
import { STATUS_LABEL, isSubtask, type DailyReview, type Meeting, type Task, type TaskStatus } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { addDays, cx, formatMinutes, friendlyDate, greeting, greetingEmoji, isoDay, nextWorkday, positionBetween, prettyDay, splitEstimate } from "../lib/util";
import "../styles/planning.css";
import { errorText } from "../lib/errors";
import { MOD } from "../lib/platform";

const COLUMNS: TaskStatus[] = ["planned", "in_progress", "blocked", "done"];
const COLUMN_LABEL: Record<string, string> = { planned: "Planned", in_progress: "In progress", blocked: "Blocked", done: "Done" };
const COLUMN_EMPTY: Record<string, string> = {
  planned: "Drag work here from the backlog",
  in_progress: "Start something — drag it here",
  blocked: "Nothing waiting. Nice.",
  done: "Finished work lands here",
};

const DRAG_A11Y = dragAccessibility((id) => (id === "overdue" ? "Overdue" : id === "due" ? "Due today" : id === "backlog" ? "Backlog" : (STATUS_LABEL[id as TaskStatus] ?? id)));
const boardCoordinates = columnCoordinates(() => ["backlog", ...COLUMNS]);

export function TodayView({ initialDay }: { initialDay?: string } = {}) {
  const ui = useUi();
  const [day, setDay] = useState(initialDay && /^\d{4}-\d{2}-\d{2}$/.test(initialDay) ? initialDay : isoDay());
  useEffect(() => {
    if (initialDay && /^\d{4}-\d{2}-\d{2}$/.test(initialDay)) setDay(initialDay); // opened from the calendar
  }, [initialDay]);
  // the page follows the clock: a tab left open overnight (or a sleeping laptop) moves on to the new day, but only if
  // it was showing "today" (someone planning another day stays there). Nothing typed is lost: the inputs keep their text.
  const shownDay = useRef(day);
  shownDay.current = day;
  const clockDay = useCurrentDay((now, ended) => {
    const followed = shownDay.current === ended;
    setDay((d) => (d === ended ? now : d));
    invalidateTasks();
    // only say "showing today" when the page really moved; someone browsing another day is just told what day it is
    toast(followed ? `It's ${prettyDay(now)} — showing today` : `It's now ${prettyDay(now)}`);
  });
  const isToday = day === clockDay;
  const { data, isLoading } = useToday(day, true);
  const { data: backlog = [] } = useTasks({ status: "backlog", plannable: true, order: "priority", limit: 80 });
  const { data: backlogTotal = backlog.length } = useTaskCount({ status: "backlog", plannable: true });
  const { data: settings } = useSettings();
  const { data: everyTask } = useTaskCount({});
  const move = useMoveTask(day);
  const [activeTask, setActiveTask] = useState<Task | null>(null);
  const [collision] = useState(inputAwareCollision);
  const [overContainer, setOverContainer] = useState<string | null>(null);
  const [showReview, setShowReview] = useState(false);

  const projectById = useProjectLookup();

  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: boardCoordinates, keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );

  const columns = useMemo(() => {
    const dueAll = [...(data?.due_today_unscheduled ?? []), ...(data?.due_elsewhere ?? [])].filter((t) => t.kind === "task"); // an initiative, epic or story is not work to plan
    const surfaced = new Set(dueAll.map((t) => t.id));
    const result: Record<string, Task[]> = {
      backlog: backlog.filter((t) => !surfaced.has(t.id)).sort((a, b) => a.priority - b.priority || a.position - b.position),
      overdue: data?.overdue ?? [],
      due: dueAll,
    };
    for (const s of COLUMNS) result[s] = (data?.tasks ?? []).filter((t) => !isSubtask(t) && t.status === s).sort((a, b) => a.position - b.position);
    return result;
  }, [data, backlog]);

  const subtaskCounts = useMemo(() => {
    const m = new Map<string, { done: number; total: number }>();
    for (const t of data?.tasks ?? []) {
      if (!isSubtask(t)) continue;
      const c = m.get(t.parent_id!) ?? { done: 0, total: 0 };
      c.total++;
      if (t.status === "done") c.done++;
      m.set(t.parent_id!, c);
    }
    return m;
  }, [data]);

  const [rolling, setRolling] = useState(false); // a roll-over is in flight: the button waits for it
  if (isLoading || !data) return <div className="page faint">Loading…</div>;

  const emptyWorkspace = everyTask === 0 && data.meetings.length === 0;
  const plan = data.plan;
  const cap = data.capacity;
  const topLevel = data.tasks.filter((t) => !isSubtask(t));
  const doneCount = topLevel.filter((t) => t.status === "done").length;
  const progress = topLevel.length ? doneCount / topLevel.length : 0;
  // an old day rolls to the next workday from today on (the server does the same), never into the past
  const todayIso = isoDay();
  const nextDay = nextWorkday(day < todayIso ? addDays(todayIso, -1) : day, settings?.workdays ?? [0, 1, 2, 3, 4]);
  const nextLabel = nextDay === todayIso ? "today" : nextDay === addDays(day < todayIso ? todayIso : day, 1) ? "tomorrow" : new Date(`${nextDay}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "long", timeZone: "UTC" });
  const dayOff = !!data.time && data.time.work_minutes === 0 && plan.capacity_mode === "auto";
  const loadPct = cap.capacity_minutes ? Math.min(1, cap.planned_minutes / cap.capacity_minutes) : 1;

  const containerOf = (id: string): string | undefined => {
    if (id in columns) return id;
    return Object.keys(columns).find((k) => columns[k]!.some((t) => t.id === id));
  };

  const setStar = (t: Task) => {
    const ids = plan.top_priority_ids;
    const next = ids.includes(t.id) ? ids.filter((i) => i !== t.id) : [...ids, t.id];
    if (next.length > 3) {
      toast("Three top priorities max", { description: "Unstar one first — focus is the point." });
      return;
    }
    api.updateDay(day, { top_priority_ids: next }).then(() => invalidateTasks());
  };

  const toggleDone = (t: Task) => {
    const prev = t.status;
    const next: TaskStatus = prev === "done" ? "planned" : "done";
    move.mutate(
      { id: t.id, status: next, scheduled_date: t.scheduled_date ?? day },
      {
        onSuccess: () => {
          if (next !== "done") return;
          const remainingTop = plan.top_priority_ids.filter((id) => id !== t.id && topLevel.find((x) => x.id === id)?.status !== "done");
          const allTop = remainingTop.length === 0 && plan.top_priority_ids.includes(t.id);
          if (allTop) celebrate("top3");
          toast.success(allTop ? "🎉 All top priorities done" : "Completed", {
            description: t.title,
            action: { label: "Undo", onClick: () => move.mutate({ id: t.id, status: prev }) },
          });
        },
      },
    );
  };

  const onDragStart = (e: DragStartEvent) => {
    collision.track(e.activatorEvent);
    setActiveTask((e.active.data.current?.task as Task) ?? null);
  };
  const onDragOver = (e: DragOverEvent) => setOverContainer(e.over ? (containerOf(String(e.over.id)) ?? null) : null);
  const onDragEnd = (e: DragEndEvent) => {
    setActiveTask(null);
    setOverContainer(null);
    const { active, over } = e;
    if (dropOutsideBoard(e)) return; // released on a sidebar target (Backlog, Sprint …)
    if (!over) return;
    const from = containerOf(String(active.id));
    const to = containerOf(String(over.id));
    if (!to || !from) return;
    const list = columns[to]!.filter((t) => t.id !== active.id);
    let index = list.findIndex((t) => t.id === over.id);
    if (index === -1) index = list.length;
    else if (from === to) {
      const oldIndex = columns[to]!.findIndex((t) => t.id === active.id);
      const overIndex = columns[to]!.findIndex((t) => t.id === over.id);
      if (oldIndex < overIndex) index += 1;
    }
    const position = positionBetween(list[index - 1]?.position, list[index]?.position);
    if (to === "overdue" || to === "due") return; // those lists fill themselves; nothing is dropped into them
    if (collision.wasKeyboard()) refocusCard(String(active.id));
    // A drop that changes a task's state says so, and can be undone.
    const before = active.data.current?.task as Task | undefined;
    const announce = (message: string) => () => before && announceMove(before, message);
    if (to === "backlog") {
      if (from !== "backlog") move.mutate({ id: String(active.id), status: "backlog", position }, { onSuccess: announce("Moved to the backlog") });
      return;
    }
    if (from === to && position === columns[to]!.find((t) => t.id === active.id)?.position) return;
    move.mutate(
      { id: String(active.id), status: to as TaskStatus, scheduled_date: day, position },
      { onSuccess: from === to ? undefined : announce(to === "done" ? "Completed" : `Moved to ${COLUMN_LABEL[to] ?? to}`) },
    );
  };

  const card = (t: Task, containerId: string) => (
    <SortableTaskCard
      key={t.id}
      containerId={containerId}
      task={t}
      project={t.project_id ? projectById.get(t.project_id) : undefined}
      subtasks={subtaskCounts.get(t.id)}
      starred={plan.top_priority_ids.includes(t.id)}
      onOpen={ui.openTask}
      onPlan={containerId === "backlog" ? (t, d) => move.mutate({ id: t.id, scheduled_date: d }, { onSuccess: () => announceMove(t, `Planned for ${friendlyDate(d)}`) }) : undefined}
      onToggleDone={containerId === "backlog" ? undefined : toggleDone}
      onToggleStar={containerId === "backlog" || containerId === "overdue" || containerId === "due" ? undefined : setStar}
      showSchedule={containerId === "backlog" || containerId === "overdue" || containerId === "due"}
    />
  );

  return (
    <div className="page wide">
      <header className="hero">
        <div>
          <div className="hero-greeting">
            {isToday ? `${greetingEmoji()} ${greeting()}` : "Planning"}
            <span className="faint">·</span>
            <div style={{ display: "inline-flex", gap: 2 }}>
              <button className="btn icon sm ghost" aria-label="Previous day" onClick={() => setDay(addDays(day, -1))}>
                <ChevronLeft />
              </button>
              {!isToday && (
                <button className="btn sm ghost" onClick={() => setDay(clockDay)}>
                  Back to today
                </button>
              )}
              <button className="btn icon sm ghost" aria-label="Next day" onClick={() => setDay(addDays(day, 1))}>
                <ChevronRight />
              </button>
            </div>
          </div>
          <h1 className="hero-title">{prettyDay(day)}</h1>
          <ObjectiveInput key={`${day}-${plan.objective}`} day={day} value={plan.objective} />
        </div>
        <div className="hero-stats">
          <ProgressRing value={progress} label={`${doneCount} of ${topLevel.length} tasks done`} />
          <div className={cx("stat", cap.overcommitted && !dayOff && "warn")}>
            <div className="stat-label">
              <Gauge /> Planned focus
              {plan.capacity_mode === "manual" ? (
                <button
                  className="chip"
                  style={{ cursor: "pointer", marginLeft: "auto" }}
                  title="Capacity was set by hand — click to compute it from working hours and meetings again"
                  onClick={() => api.updateDay(day, { capacity_mode: "auto" }).then(() => invalidateTasks())}
                >
                  manual · reset
                </button>
              ) : (
                <span
                  className="chip accent"
                  style={{ marginLeft: "auto" }}
                  title={data.time ? `Working hours ${formatMinutes(data.time.work_minutes)} − meetings ${formatMinutes(data.time.meeting_minutes)} − buffer` : "Working hours − meetings − buffer"}
                >
                  auto
                </span>
              )}
            </div>
            <div className="stat-value">
              {formatMinutes(cap.planned_minutes)}
              <small>
                {" / "}
                <CapacityInput day={day} value={plan.capacity_minutes} />h
                {dayOff && <span className="chip day-off-chip" title="No working hours on this day, so there is no capacity to exceed">Day off</span>}
              </small>
            </div>
            <div className="capacity-track">
              <motion.i
                initial={false}
                animate={{ width: `${loadPct * 100}%` }}
                style={{ background: cap.overcommitted && !dayOff ? "var(--red)" : dayOff ? "var(--text-3)" : loadPct > 0.85 ? "var(--orange)" : "var(--green)" }}
              />
            </div>
          </div>
          <div className="stat">
            <div className="stat-label">
              <CircleCheckBig /> Done
            </div>
            <div className="stat-value">
              {doneCount}
              <small> tasks · {formatMinutes(cap.done_minutes)}</small>
            </div>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {cap.overcommitted && !dayOff && (
          <motion.div className="alert-strip" style={{ marginBottom: 16 }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <AlertTriangle /> You’ve planned {formatMinutes(-cap.remaining_capacity)} more than your capacity. Move something back to the backlog or tomorrow.
            {cap.unestimated_count > 0 && <span className="faint"> ({cap.unestimated_count} task(s) without an estimate counted as {formatMinutes(settings?.default_task_minutes ?? 30)} each — set their time on the card)</span>}
          </motion.div>
        )}
      </AnimatePresence>

      {isToday && <GettingStarted empty={emptyWorkspace} />}
      {(data.meetings.length > 0 || isToday) && <TodayMeetings day={day} isToday={isToday} meetings={data.meetings} minutes={data.time?.meeting_minutes_total ?? 0} />}
      <DayTimeline day={day} />

      <DndContext sensors={sensors} accessibility={DRAG_A11Y} collisionDetection={collision.detect} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setActiveTask(null)}>
        <div className="today-layout">
          <aside className="tray">
            {data.overdue.length > 0 && (
              <div className="tray-panel" style={{ borderColor: "color-mix(in srgb, var(--red) 30%, var(--border))" }}>
                <div className="tray-head">
                  <span className="section-label" style={{ color: "var(--red-text)" }}>
                    Overdue · {data.overdue.length}
                  </span>
                  <button
                    className="btn sm ghost"
                    onClick={() => void bulkMove(data.overdue, (t) => api.moveTask(t.id, { scheduled_date: day }), (n) => {
                      const timed = data.overdue.filter((t) => t.timebox_start).length; // a start time belongs to its day
                      return `Moved ${n} overdue ${n === 1 ? "task" : "tasks"} to ${isToday ? "today" : friendlyDate(day)}${timed ? ` · ${timed} start ${timed === 1 ? "time was" : "times were"} cleared` : ""}`;
                    })}
                  >
                    Move all to {isToday ? "today" : prettyDay(day)} <ArrowRight />
                  </button>
                </div>
                <SortableContext id="overdue" items={columns.overdue!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  {columns.overdue!.map((t) => card(t, "overdue"))}
                </SortableContext>
              </div>
            )}
            {columns.due!.length > 0 && (
              <div className="tray-panel" aria-label="Due">
                <div className="tray-head">
                  <span className="section-label">Due · {columns.due!.length}</span>
                </div>
                <SortableContext id="due" items={columns.due!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  {columns.due!.map((t) => card(t, "due"))}
                </SortableContext>
              </div>
            )}
            <DroppablePanel id="backlog" active={overContainer === "backlog" && activeTask?.status !== "backlog"}>
              <div className="tray-head">
                <span className="section-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Inbox size={13} /> Backlog · {backlogTotal}
                </span>
                <button className="btn sm ghost" onClick={() => ui.navigate("backlog")}>
                  All <ArrowRight />
                </button>
              </div>
              <SortableContext id="backlog" items={columns.backlog!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {columns.backlog!.slice(0, 40).map((t) => card(t, "backlog"))}
              </SortableContext>
              {backlogTotal > 40 && columns.backlog!.length > 0 && (
                <button className="btn sm ghost tray-more" onClick={() => ui.navigate("backlog")}>
                  +{backlogTotal - Math.min(40, columns.backlog!.length)} more in the backlog <ArrowRight />
                </button>
              )}
              {columns.backlog!.length === 0 && <div className="column-empty">Backlog is clear</div>}
            </DroppablePanel>
          </aside>

          <div className="board">
            {COLUMNS.map((status) => {
              const tasks = columns[status]!;
              const mins = tasks.reduce((s, t) => s + (t.estimate_minutes ?? 0), 0);
              return (
                <DroppableColumn key={status} id={status} active={overContainer === status && activeTask?.status !== status}>
                  <div className="column-head">
                    <StatusDot status={status} /> {COLUMN_LABEL[status]} <span className="count">{tasks.length}</span>
                    {mins > 0 && <span className="mins">{formatMinutes(mins)}</span>}
                  </div>
                  <SortableContext id={status} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                    <AnimatePresence initial={false}>
                      {tasks.map((t) => (
                        <motion.div key={t.id} layout="position" initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.18 }}>
                          {card(t, status)}
                        </motion.div>
                      ))}
                    </AnimatePresence>
                  </SortableContext>
                  {tasks.length === 0 && <div className="column-empty">{COLUMN_EMPTY[status]}</div>}
                  {status === "planned" && <AddRow placeholder="Add task (~50m)" defaults={{ scheduled_date: day }} />}
                </DroppableColumn>
              );
            })}
          </div>
        </div>

        <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
          {activeTask && <TaskCard task={activeTask} overlay onOpen={() => {}} project={activeTask.project_id ? projectById.get(activeTask.project_id) : undefined} />}
        </DragOverlay>
      </DndContext>

      <div className="day-actions">
        <button
          className="btn"
          onClick={async () => {
            const j = await api.journal(day);
            ui.navigate("notes", j.id);
          }}
        >
          <BookOpen /> {data.journal ? "Open journal" : "Start today’s journal"}
        </button>
        <button className={cx("btn", showReview && "primary")} onClick={() => setShowReview((s) => !s)}>
          <MoonStar /> {plan.review.completed_at ? "Review complete" : "End-of-day review"}
        </button>
        <button
          className="btn ghost"
          title={`Move unfinished tasks to the next working day (${prettyDay(nextDay)}); their start times are dropped`}
          disabled={rolling}
          aria-busy={rolling}
          onClick={async () => {
            if (rolling) return;
            setRolling(true);
            try {
              const r = await api.rollOver(day);
              invalidateTasks();
              const changed = r.moved + r.held;
              if (changed === 0) {
                toast.success(r.past_due ? `Nothing moved: ${plural(r.past_due, "task is", "tasks are")} due ${day === todayIso ? "today" : "that day"} or overdue` : "Nothing to roll over");
                return;
              }
              const note = r.past_due
                ? `${plural(r.past_due, "task", "tasks")} would pass ${r.past_due === 1 ? "its" : "their"} deadline: ${[r.held ? `${r.held} moved to ${r.held === 1 ? "its" : "their"} due day` : "", r.past_due - r.held ? `${r.past_due - r.held} left where ${r.past_due - r.held === 1 ? "it is" : "they are"}` : ""].filter(Boolean).join(", ")}.`
                : undefined;
              const where = r.moved ? friendlyDate(r.target) : "its due day";
              (r.past_due ? toast.warning : toast.success)(`Moved ${plural(changed, "task", "tasks")} to ${r.moved ? where : "their due days"}`, {
                ...(note ? { description: note } : {}),
                action: { label: "Undo", onClick: () => undoRollOver(r.undo) },
              });
            } catch (e) {
              toast.error(errorText(e));
            } finally {
              setRolling(false);
            }
          }}
        >
          <CalendarCheck2 /> Roll unfinished to {nextLabel}
        </button>
      </div>

      <AnimatePresence>
        {showReview && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>
            <ReviewCard key={day} day={day} review={plan.review} tasks={topLevel} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

const GETTING_STARTED_KEY = "ppos.gettingStarted.dismissed";

/** A few first steps, shown only while the workspace has no tasks; "Dismiss" keeps it away for good. */
function GettingStarted({ empty }: { empty: boolean }) {
  const ui = useUi();
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(GETTING_STARTED_KEY) === "1";
    } catch {
      return false;
    }
  });
  if (!empty || hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(GETTING_STARTED_KEY, "1");
    } catch {
      /* private window: it comes back next time */
    }
  };
  return (
    <section className="card getting-started" aria-label="Getting started">
      <div className="tray-head">
        <h3>
          <Sparkles size={16} /> Getting started
        </h3>
        <button className="btn icon sm ghost" aria-label="Dismiss getting started" onClick={dismiss}>
          <X />
        </button>
      </div>
      <ol>
        <li>
          <button className="link-btn" onClick={() => ui.openCapture()}>
            Capture a task
          </button>{" "}
          — press <Kbd>C</Kbd> anywhere and type, for example <code>Call the dentist ~15m @tomorrow</code>.
        </li>
        <li>
          <button className="link-btn" onClick={() => ui.openPalette()}>
            Open the command menu
          </button>{" "}
          with <Kbd>{MOD}</Kbd> <Kbd>K</Kbd> to search, jump anywhere, or say <code>move … to friday</code>.
        </li>
        <li>Plan the day: drag work from the Backlog into Planned, or give it a day with <code>@today</code>. Starred tasks are your top three.</li>
        <li>Close the day with the end-of-day review below, and look back each Friday in Week → Weekly review.</li>
      </ol>
      <button className="btn sm" onClick={dismiss}>
        Got it
      </button>
    </section>
  );
}

function DroppableColumn({ id, active, children }: { id: string; active: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data: { container: id } });
  return (
    <section ref={setNodeRef} className={cx("column", active && "drop-active")} aria-label={STATUS_LABEL[id as TaskStatus]}>
      {children}
    </section>
  );
}

function DroppablePanel({ id, active, children }: { id: string; active: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data: { container: id } });
  return (
    <section ref={setNodeRef} className={cx("tray-panel", active && "drop-active")} aria-label="Backlog">
      {children}
    </section>
  );
}

function ObjectiveInput({ day, value }: { day: string; value: string }) {
  const [v, setV] = useState(value);
  // the day can change under a half-typed objective (midnight): the remount saves it to the day it was typed for
  const pending = useRef({ v, value, day });
  pending.current = { v, value, day };
  useEffect(
    () => () => {
      const p = pending.current;
      if (p.v !== p.value) void api.updateDay(p.day, { objective: p.v }).then(() => queryClient.invalidateQueries({ queryKey: ["today"] }));
    },
    [],
  );
  return (
    <input
      className="objective-input"
      value={v}
      placeholder="Set today’s objective — what would make today a win?"
      aria-label="Daily objective"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v === value) return;
        pending.current = { v, value: v, day }; // saved: the unmount flush has nothing left to do
        void api.updateDay(day, { objective: v }).then(() => queryClient.invalidateQueries({ queryKey: ["today"] }));
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

function CapacityInput({ day, value }: { day: string; value: number }) {
  return (
    <input
      key={`${day}-${value}`}
      className="capacity-input tnum"
      type="number"
      min={0}
      max={24}
      step={0.5}
      defaultValue={Math.round(value / 6) / 10}
      aria-label="Capacity in hours"
      title="Focus capacity (hours)"
      onBlur={(e) => {
        const mins = Math.round(Number(e.target.value) * 60);
        if (mins !== value && mins >= 0 && mins <= 1440) api.updateDay(day, { capacity_minutes: mins }).then(() => invalidateTasks());
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

/**
 * Quick add. The text goes through quick capture, so #tags, !priority, ~estimate, @day and
 * +project work here too; `defaults` (the day or project of the list it sits in) fill the rest.
 */
export function AddRow({ defaults, onAdd, placeholder = "Add task", autoFocus }: { defaults?: AddDefaults; placeholder?: string; autoFocus?: boolean; onAdd?: (title: string, estimate: number | null) => Promise<unknown> }) {
  const ui = useUi();
  const [value, setValue] = useState("");
  const busy = useRef(false);
  return (
    <label className="add-row">
      <Plus />
      <input
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={async (e) => {
          if (e.key !== "Enter" || !value.trim() || busy.current) return;
          busy.current = true; // a second Enter while this one is saving must not add a duplicate
          const text = value;
          setValue("");
          try {
            if (onAdd) {
              // a list with its own way of creating (e.g. linking to a goal): only "~50m" is understood
              const { title, minutes } = splitEstimate(text);
              await onAdd(title, minutes);
            } else {
              const task = await quickAdd(text, defaults ?? {});
              if (!task) setValue((v) => v || text); // not saved: give the text back
              else {
                const went = whereItWent(task, defaults ?? {});
                if (went) toast.success(went.label, { description: task.title, action: { label: "Open", onClick: () => ui.navigate(went.view) } });
              }
            }
          } finally {
            busy.current = false;
          }
        }}
      />
    </label>
  );
}

const REVIEW_FIELDS: { key: keyof Omit<DailyReview, "completed_at">; label: string; placeholder: string; full?: boolean }[] = [
  { key: "wins", label: "Wins", placeholder: "What went well? What are you proud of?" },
  { key: "learning", label: "What I learned", placeholder: "Insights, techniques, surprises…" },
  { key: "unfinished", label: "Unfinished", placeholder: "What didn’t get done, and why?" },
  { key: "blockers", label: "Blockers", placeholder: "What slowed you down?" },
  { key: "tomorrow_first_task", label: "Tomorrow’s first task", placeholder: "The one thing to start with", full: true },
];

function ReviewCard({ day, review, tasks }: { day: string; review: DailyReview; tasks: Task[] }) {
  const [form, setForm] = useState<Omit<DailyReview, "completed_at">>(review);
  const completed = tasks.filter((t) => t.status === "done");
  // What you type is kept: saved a moment after you stop, and when the card closes or you leave.
  const autosave = useAutosave(form, async (f) => {
    await api.saveReview(day, f);
    void queryClient.invalidateQueries({ queryKey: ["today"] }); // so reopening the card shows what was saved
  });

  const save = async (complete: boolean) => {
    await api.saveReview(day, { ...form, complete });
    autosave.markSaved();
    void queryClient.invalidateQueries({ queryKey: ["today"] });
    toast.success(complete ? "🌙 Day closed. See you tomorrow." : "Review saved");
  };

  return (
    <section className="card review-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div>
          <h3 style={{ fontSize: "1.2143rem", fontWeight: 650 }}>End-of-day review</h3>
          <div className="muted" style={{ fontSize: "0.9286rem", marginTop: 2 }}>
            {completed.length} completed ·{" "}
            {completed
              .slice(0, 4)
              .map((t) => t.title)
              .join(" · ") || "nothing completed yet"}
          </div>
        </div>
        <button
          className="btn"
          onClick={async () => {
            const d = await api.reviewDraft(day);
            setForm((f) => ({
              ...f,
              unfinished: f.unfinished || d.unfinished,
              blockers: f.blockers || d.blockers,
              tomorrow_first_task: f.tomorrow_first_task || d.tomorrow_first_task,
            }));
            toast("Pre-filled from today’s board");
          }}
        >
          <Wand2 /> Pre-fill from today
        </button>
      </div>
      <div className="review-grid">
        {REVIEW_FIELDS.map(({ key, label, placeholder, full }) => (
          <label key={key} className={full ? "full" : undefined}>
            {label}
            {full ? (
              <input className="input" value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            ) : (
              <textarea className="textarea" rows={3} value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            )}
          </label>
        ))}
      </div>
      <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
        <button className="btn primary" onClick={() => save(true)}>
          <Sparkles /> Complete review
        </button>
        <button className="btn ghost" onClick={() => save(false)}>
          Save draft
        </button>
        {review.completed_at && <span className="faint" style={{ fontSize: "0.8571rem" }}>Completed {new Date(review.completed_at).toLocaleTimeString()}</span>}
      </div>
    </section>
  );
}

function TodayMeetings({ day, isToday, meetings, minutes }: { day: string; isToday: boolean; meetings: Meeting[]; minutes: number }) {
  const ui = useUi();
  const [open, setOpen] = useState(true);
  return (
    <section className="card" style={{ padding: "10px 12px", marginBottom: 16 }}>
      <div className="tray-head" style={{ padding: "0 2px 6px" }}>
        <button className="btn sm ghost" style={{ paddingLeft: 2 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <CalendarClock /> <strong>{isToday ? "Meetings today" : `Meetings · ${prettyDay(day)}`}</strong>
          <span className="faint">
            {meetings.length} · {formatMinutes(minutes)}
          </span>
        </button>
        <div style={{ display: "flex", gap: 4 }}>
          <button className="btn sm ghost" onClick={() => ui.navigate("meetings")}>
            Insights
          </button>
          <button className="btn sm ghost" onClick={() => ui.openLogCall()}>
            <Phone /> Log call
          </button>
          <button className="btn sm" onClick={() => ui.openScheduleMeeting({ day })}>
            <CalendarPlus /> Add meeting
          </button>
        </div>
      </div>
      {open &&
        (meetings.length === 0 ? (
          <div className="faint" style={{ fontSize: "0.8929rem", padding: "2px 4px 4px" }}>
            No meetings {isToday ? "today" : "on this day"} — a full day for focus. Use “Add meeting” for one-time or recurring meetings.
          </div>
        ) : (
          <div className="meeting-list">
            {meetings.map((m) => (
              <MeetingRow key={m.id} m={m} />
            ))}
          </div>
        ))}
    </section>
  );
}
