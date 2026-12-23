import {
  DndContext,
  type DragEndEvent,
  type DragOverEvent,
  DragOverlay,
  type DragStartEvent,
  KeyboardSensor,
  PointerSensor,
  
  useSensor,
  useSensors } from "@dnd-kit/core";
import { snapshot, undoMoves } from "../lib/bulk";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { SortableTaskCard, TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { useCurrentDay } from "../lib/dayClock";
import { announceMove } from "../lib/bulk";
import { celebrate } from "../lib/celebrate";
import { columnCoordinates, dragAccessibility, inputAwareCollision, refocusCard } from "../lib/dnd";
import { dropOutsideBoard } from "../lib/drop";
import { invalidateTasks,  useMoveTask, useProjectLookup, useSettings, useTaskCount, useTasks, useToday } from "../lib/queries";
import { STATUS_LABEL, isSubtask,   type Task, type TaskStatus } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { addDays,   friendlyDate,   isoDay, nextWorkday, positionBetween, prettyDay } from "../lib/util";
import "../styles/planning.css";
import { WidgetGrid } from "../components/WidgetGrid";
import { WIDGETS } from "../components/widgetRegistry";
import { COLUMNS, COLUMN_LABEL, TodayContext, type TodayCtx } from "./today/ctx";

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
            action: { label: "Undo", onClick: () => undoMoves([snapshot(t)]) },
          });
        },
      },
    );
  };

  const onDragStart = (e: DragStartEvent) => {
    if (String(e.active.id).startsWith("lw:")) return; // a widget being moved in edit mode (WidgetGrid listens to those)
    collision.track(e.activatorEvent);
    setActiveTask((e.active.data.current?.task as Task) ?? null);
  };
  const onDragOver = (e: DragOverEvent) => setOverContainer(e.over ? (containerOf(String(e.over.id)) ?? null) : null);
  const onDragEnd = (e: DragEndEvent) => {
    if (String(e.active.id).startsWith("lw:")) return;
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

  const ctx: TodayCtx = {
    day, setDay, isToday, clockDay, todayIso, data, settings, columns, backlogTotal, topLevel, doneCount, progress, dayOff, loadPct, emptyWorkspace,
    overContainer, activeTask, card, showReview, setShowReview, rolling, setRolling, nextDay, nextLabel,
  };

  return (
    <div className="page wide">
      <TodayContext.Provider value={ctx}>
        <DndContext sensors={sensors} accessibility={DRAG_A11Y} collisionDetection={collision.detect} onDragStart={onDragStart} onDragOver={onDragOver} onDragEnd={onDragEnd} onDragCancel={() => setActiveTask(null)}>
          <WidgetGrid page="today" registry={WIDGETS.today!} />
          <DragOverlay dropAnimation={{ duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" }}>
            {activeTask && <TaskCard task={activeTask} overlay onOpen={() => {}} project={activeTask.project_id ? projectById.get(activeTask.project_id) : undefined} />}
          </DragOverlay>
        </DndContext>
      </TodayContext.Provider>
    </div>
  );
}

export { AddRow } from "./today/parts";
