import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useDroppable,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CalendarPlus, ArrowRight, CalendarCheck2, Inbox, CalendarRange, ChevronLeft, ChevronRight, ClipboardCheck, Rocket, Sparkles, Target } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DayTimeChart } from "../components/charts";
import { EmojiPicker } from "../components/EmojiPicker";
import { SortableTaskCard, TaskCard } from "../components/TaskCard";
import { api } from "../lib/api";
import { celebrate } from "../lib/celebrate";
import { columnCoordinates, dragAccessibility, inputAwareCollision, refocusCard } from "../lib/dnd";
import { dropOutsideBoard } from "../lib/drop";
import { invalidateTasks, queryClient, useMoveTask, useProjectLookup, useTaskCount, useTasks, useToggleDone, useWeek } from "../lib/queries";
import { useAutosave } from "../lib/autosave";
import { useCurrentDay } from "../lib/dayClock";
import { announceMove } from "../lib/bulk";
import type { Task, Week, WeeklyObjective } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { plural, undoRollOver } from "../lib/rollover";
import { addDays, clockTime, cx, formatMinutes, friendlyDate, isoDay, mondayOf } from "../lib/util";
import "../styles/planning.css";
import { AddRow } from "./TodayView";
import { appendBullets, GroundedDraft } from "../components/GroundedDraft";
import { errorText } from "../lib/errors";

type Tab = "plan" | "review";

/** 1280-1599px: the Backlog tray is a strip above the days (see planning.css), so its cards sort sideways. */
const TRAY_STRIP = "(min-width: 1280px) and (max-width: 1599px)";
function useTrayStrategy() {
  const [strip, setStrip] = useState(() => window.matchMedia?.(TRAY_STRIP)?.matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(TRAY_STRIP);
    if (!mq) return;
    const on = () => setStrip(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, []);
  return strip ? horizontalListSortingStrategy : verticalListSortingStrategy;
}

export function WeekView({ initialTab = "plan" }: { initialTab?: Tab }) {
  const [anchor, setAnchor] = useState(isoDay());
  // follows the clock like Today: a week left open over the weekend moves to the new week, unless you had browsed elsewhere
  const clockDay = useCurrentDay((now, ended) => {
    setAnchor((a) => (mondayOf(a) === mondayOf(ended) ? now : a));
    invalidateTasks();
  });
  const [tab, setTab] = useState<Tab>(initialTab);
  useEffect(() => setTab(initialTab), [initialTab]); // the sidebar's "Week" link, from the review tab, shows the plan
  const monday = mondayOf(anchor);
  const { data: week } = useWeek(monday, true);
  const thisWeek = monday === mondayOf(clockDay);
  const range = `${fmt(monday)} – ${fmt(addDays(monday, 6))}`;

  return (
    <div className="page wide">
      <header className="page-head">
        <div>
          <div className="hero-greeting">
            {thisWeek ? "This week" : monday > mondayOf(clockDay) ? "Upcoming week" : "Past week"}
            <span className="faint">·</span>
            <div style={{ display: "inline-flex", gap: 2 }}>
              <button className="btn icon sm ghost" aria-label="Previous week" onClick={() => setAnchor(addDays(monday, -7))}>
                <ChevronLeft />
              </button>
              {!thisWeek && (
                <button className="btn sm ghost" onClick={() => setAnchor(clockDay)}>
                  This week
                </button>
              )}
              <button className="btn icon sm ghost" aria-label="Next week" onClick={() => setAnchor(addDays(monday, 7))}>
                <ChevronRight />
              </button>
            </div>
          </div>
          <h1 className="page-title">{range}</h1>
          {week?.sprint && (
            <div className="page-sub" style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <Rocket size={14} /> {week.sprint.name}
              {week.sprint.goal && <span className="faint">— {week.sprint.goal}</span>}
            </div>
          )}
        </div>
      </header>
      <div className="tabs" role="tablist">
        <button role="tab" aria-selected={tab === "plan"} onClick={() => setTab("plan")}>
          <CalendarRange /> Plan
        </button>
        <button role="tab" aria-selected={tab === "review"} onClick={() => setTab("review")}>
          <ClipboardCheck /> Weekly review
        </button>
      </div>
      {!week ? <div className="faint">Loading…</div> : tab === "plan" ? <WeekPlan week={week} /> : <WeekReviewPanel key={week.week_start} week={week} onPlanNext={() => { setAnchor(addDays(monday, 7)); setTab("plan"); }} />}
    </div>
  );
}

const fmt = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function Objectives({ week }: { week: Week }) {
  const [items, setItems] = useState<WeeklyObjective[]>(() => {
    const o = [...week.plan.objectives];
    while (o.length < 3) o.push({ text: "", done: false });
    return o;
  });
  const save = (next: WeeklyObjective[]) =>
    api.updateWeek(week.week_start, { objectives: next.filter((o) => o.text.trim()) }).then(() => queryClient.invalidateQueries({ queryKey: ["week"] }));
  return (
    <section className="card panel" style={{ marginBottom: 14 }}>
      <h3>
        <Target size={16} /> Weekly objectives <span className="faint" style={{ fontWeight: 400, fontSize: "0.8929rem" }}>three outcomes that make this week a success</span>
      </h3>
      <div className="objectives">
        {items.map((o, i) => (
          <div key={i} className="objective-row">
            <input
              type="checkbox"
              className="check"
              checked={o.done}
              disabled={!o.text.trim()}
              aria-label={`Objective ${i + 1} done`}
              onChange={() => {
                const next = items.map((x, j) => (j === i ? { ...x, done: !x.done } : x));
                setItems(next);
                void save(next);
              }}
            />
            <EmojiPicker
              value={o.emoji}
              label={`Objective ${i + 1} emoji`}
              onChange={(e) => {
                const next = items.map((x, j) => (j === i ? { ...x, emoji: e } : x));
                setItems(next);
                void save(next);
              }}
            />
            <input
              className="input"
              value={o.text}
              placeholder={["e.g. Proposal sent to the client", "e.g. Budget draft reviewed", "e.g. Quarterly goals written down"][i]}
              aria-label={`Objective ${i + 1}`}
              onChange={(e) => setItems(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
              onBlur={() => void save(items)}
              onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
            />
          </div>
        ))}
      </div>
    </section>
  );
}

function WeekPlan({ week }: { week: Week }) {
  const trayStrategy = useTrayStrategy();
  const [trayOpen, setTrayOpen] = useState(false); // 1280-1599px only: the Backlog bar at the bottom, open or closed
  const ui = useUi();
  const move = useMoveTask();
  const projectById = useProjectLookup();
  const [active, setActive] = useState<Task | null>(null);
  const [rolling, setRolling] = useState(false); // a roll-over is in flight: the button waits for it
  // an old week rolls into the current one, never another past week
  const rollTarget = week.week_start < mondayOf(isoDay()) ? "this week" : "next week";
  const laneRef = useRef<HTMLElement | null>(null);
  const [collision] = useState(() => inputAwareCollision(() => (laneRef.current?.classList.contains("disabled") ? laneRef.current : null)));
  const [over, setOver] = useState<string | null>(null);
  const today = isoDay();
  const toggleDone = useToggleDone();
  const hasSprint = !!week.sprint;
  // Backlog work can be dragged onto any day, with or without a sprint.
  const { data: backlogAll = [] } = useTasks({ status: "backlog", top_level: true, order: "priority", limit: 60 });
  const { data: backlogTotal = backlogAll.length } = useTaskCount({ status: "backlog", top_level: true });
  const backlog = useMemo(() => {
    const taken = new Set([...week.sprint_backlog, ...week.days.flatMap((d) => d.tasks)].map((t) => t.id));
    return backlogAll.filter((t) => !taken.has(t.id));
  }, [backlogAll, week]);
  const columnIds = useMemo(() => [...week.days.map((d) => d.day), "backlog", ...(hasSprint ? ["sprint-backlog"] : [])], [week, hasSprint]);
  const gridRef = useRef<HTMLDivElement>(null);
  const sideRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 1280-1599px: the Backlog bar sticks to the bottom. Tell the toaster how tall it is so a toast sits above it.
    const side = sideRef.current;
    if (!side) return;
    const mq = window.matchMedia("(min-width: 1280px) and (max-width: 1599px)");
    const set = () => document.documentElement.style.setProperty("--week-bar", mq.matches ? `${side.offsetHeight}px` : "0px");
    set();
    const ro = new ResizeObserver(set);
    ro.observe(side);
    mq.addEventListener("change", set);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", set);
      document.documentElement.style.removeProperty("--week-bar");
    };
  }, []);
  useEffect(() => {
    // On narrow screens the grid scrolls sideways: bring today into view. Only the grid moves, and
    // only sideways: scrollIntoView would also scroll the page down to the tall day column.
    const grid = gridRef.current;
    const el = grid?.querySelector<HTMLElement>(".week-day.today");
    if (grid && el) grid.scrollLeft += el.getBoundingClientRect().left - grid.getBoundingClientRect().left - (grid.clientWidth - el.clientWidth) / 2;
  }, [week.week_start]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: columnCoordinates(() => columnIds), keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );
  const containerOf = (id: string) =>
    columnIds.includes(id)
      ? id
      : (week.days.find((d) => d.tasks.some((t) => t.id === id))?.day ?? (week.sprint_backlog.some((t) => t.id === id) ? "sprint-backlog" : backlog.some((t) => t.id === id) ? "backlog" : undefined));

  // "Plan for…" offers the days of the week on screen (not the real next eight days), past days left out
  const planDays = week.days.map((d) => d.day).filter((d) => d >= today);
  const planFor = (t: Task, day: string) => move.mutate({ id: t.id, scheduled_date: day }, { onSuccess: () => announceMove(t, `Planned for ${friendlyDate(day)}`) });

  const onDragEnd = (e: DragEndEvent) => {
    setActive(null);
    setOver(null);
    if (dropOutsideBoard(e)) return;
    if (!e.over) {
      // Released on the sprint lane while no sprint covers this week: say why nothing happened.
      const lane = laneRef.current?.getBoundingClientRect();
      const start = e.activatorEvent as PointerEvent;
      if (lane && !hasSprint && "clientX" in start) {
        const x = start.clientX + e.delta.x;
        const y = start.clientY + e.delta.y;
        if (x >= lane.left && x <= lane.right && y >= lane.top && y <= lane.bottom) toast("No sprint covers this week", { description: "Plan a sprint to use this lane. The task stayed where it was." });
      }
      return;
    }
    const to = containerOf(String(e.over.id));
    const from = containerOf(String(e.active.id));
    if (!to || to === from) return;
    const id = String(e.active.id);
    if (collision.wasKeyboard()) refocusCard(id);
    const before = e.active.data.current?.task as Task | undefined;
    if (to === "backlog") {
      move.mutate({ id, status: "backlog" }, { onSuccess: () => before && announceMove(before, "Moved to the backlog") });
    } else if (to === "sprint-backlog") {
      // Only a real sprint accepts drops here (the lane is disabled without one). Work that is not
      // in it yet is committed to it; either way it loses its day and waits to be scheduled.
      const sprint = week.sprint;
      if (!sprint) return;
      const task = (active?.id === id ? active : null) ?? week.days.flatMap((d) => d.tasks).find((t) => t.id === id);
      const join = task && task.sprint_id === sprint.id ? Promise.resolve() : api.addToSprint(sprint.id, [id], "committed");
      void join
        .then(() => move.mutateAsync({ id, unschedule: true }))
        .then(() => toast.success(`In ${sprint.name}, not scheduled yet`))
        .catch((err: Error) => {
          toast.error(errorText(err));
          invalidateTasks();
        });
    } else move.mutate({ id, scheduled_date: to }, { onSuccess: () => (before ? announceMove(before, `Planned for ${friendlyDate(to)}`) : toast.success(`Planned for ${friendlyDate(to)}`)) });
  };

  return (
    <>
      <Objectives key={week.week_start} week={week} />
      <DndContext
        sensors={sensors}
        accessibility={DRAG_A11Y}
        collisionDetection={collision.detect}
        onDragStart={(e) => {
          collision.track(e.activatorEvent);
          setActive((e.active.data.current?.task as Task) ?? null);
        }}
        onDragOver={(e) => setOver(e.over ? (containerOf(String(e.over.id)) ?? null) : null)}
        onDragEnd={onDragEnd}
        onDragCancel={() => setActive(null)}
      >
        <div className="week-layout">
          <div className="week-grid" ref={gridRef}>
            {week.days.map((d) => {
              const off = d.time.work_minutes === 0;
              const meetShare = d.time.work_minutes ? Math.min(1, d.time.meeting_minutes / d.time.work_minutes) : 0;
              const planShare = d.time.work_minutes ? Math.min(1 - meetShare, d.planned_minutes / d.time.work_minutes) : 0;
              const over_ = d.planned_minutes > d.capacity_minutes;
              return (
                <DayColumn key={d.day} id={d.day} className={cx(d.day === today && "today", off && "off", over === d.day && active && "drop-active")}>
                  <div className="wd-head">
                    <span className="wd-name">{new Date(`${d.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" })}</span>
                    <span className="wd-date">{Number(d.day.slice(8))}</span>
                    <button
                      className="btn icon sm ghost wd-add-meeting"
                      aria-label={`Add meeting on ${d.day}`}
                      title="Add a meeting on this day"
                      onClick={() => ui.openScheduleMeeting({ day: d.day })}
                    >
                      <CalendarPlus />
                    </button>
                  </div>
                  {!off && (
                    <>
                      <div className="wd-load" title={`Meetings ${formatMinutes(d.time.meeting_minutes)} · planned ${formatMinutes(d.planned_minutes)} · capacity ${formatMinutes(d.capacity_minutes)}`}>
                        <i style={{ width: `${meetShare * 100}%`, background: "var(--series-2)" }} />
                        <i style={{ width: `${planShare * 100}%`, background: over_ ? "var(--red)" : "var(--series-1)", marginLeft: meetShare && planShare ? 2 : 0 }} />
                      </div>
                      <div className="wd-stats" title="Planned work / capacity after meetings and buffer">
                        <span style={over_ ? { color: "var(--red)", fontWeight: 600 } : undefined}>
                          {formatMinutes(d.planned_minutes)} / {formatMinutes(d.capacity_minutes)}
                        </span>
                        {d.time.meeting_minutes > 0 && <span>{formatMinutes(d.time.meeting_minutes)} mtg</span>}
                      </div>
                    </>
                  )}
                  {(d.due ?? []).length > 0 && (
                    <div className="wd-dues" aria-label={`Due on ${friendlyDate(d.day)}`}>
                      {d.due!.map((t) => (
                        <button key={t.id} className={cx("wd-due", d.day < today && "late")} title={`Due ${friendlyDate(d.day)}${t.scheduled_date ? `, planned for ${friendlyDate(t.scheduled_date)}` : ", not planned"}`} onClick={() => ui.openTask(t.id)}>
                          <AlarmClock /> <span className="wd-due-label">Due</span> <span className="wd-due-title">{t.title}</span>
                        </button>
                      ))}
                    </div>
                  )}
                  {d.meetings.length > 0 && (
                    <div className="wd-meetings">
                      {d.meetings.slice(0, 5).map((m) => (
                        <div key={m.id} className={cx("wd-meeting", m.effective_status === "skipped" && "skipped")} title={`${m.title} · ${formatMinutes(m.duration_minutes)}`}>
                          {m.all_day ? "All day" : clockTime(m.start_at)} {m.title}
                        </div>
                      ))}
                      {d.meetings.length > 5 && <div className="faint" style={{ fontSize: "0.7857rem" }}>+{d.meetings.length - 5} more</div>}
                    </div>
                  )}
                  <SortableContext id={d.day} items={d.tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                    {d.tasks.map((t) => (
                      <SortableTaskCard key={t.id} containerId={d.day} task={t} onOpen={ui.openTask} onToggleDone={toggleDone} project={t.project_id ? projectById.get(t.project_id) : undefined} />
                    ))}
                  </SortableContext>
                  <AddRow placeholder="Add" defaults={{ scheduled_date: d.day }} />
                </DayColumn>
              );
            })}
          </div>
          <div ref={sideRef} className={cx("week-side", trayOpen && "tray-open")}>
          {!hasSprint && (
            <DayColumn id="sprint-backlog" disabled innerRef={laneRef} className="lane disabled slim">
              <div className="slim-lane">
                <Rocket size={13} />
                <span>
                  <strong>No sprint this week</strong> <span className="faint">· drops are off</span>
                </span>
                <button className="btn sm" onClick={() => ui.navigate("sprint")}>
                  Start a sprint
                </button>
              </div>
            </DayColumn>
          )}
          <DayColumn id="backlog" className={cx("lane", "backlog-lane", over === "backlog" && active && "drop-active")}>
            <div className="tray-head">
              <span className="section-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Inbox size={13} /> Backlog · {backlogTotal}
              </span>
              <span style={{ display: "flex", gap: 4 }}>
                <button className="btn sm ghost tray-toggle" aria-expanded={trayOpen} aria-controls="week-tray" onClick={() => {
                    setTrayOpen((o) => !o);
                    // opening: keep the day headers in view above the bar
                    if (!trayOpen) requestAnimationFrame(() => gridRef.current?.querySelector(".wd-head")?.scrollIntoView({ block: "nearest" }));
                  }}>
                  {trayOpen ? "Hide" : "Show"}
                </button>
                <button className="btn sm ghost" onClick={() => ui.navigate("backlog")}>
                  All <ArrowRight />
                </button>
              </span>
            </div>
            <div className="faint tray-hint" style={{ fontSize: "0.8571rem", padding: "0 4px" }}>
              Drag work onto a day to plan it. No sprint needed.
            </div>
            <SortableContext id="backlog" items={backlog.map((t) => t.id)} strategy={trayStrategy}>
              <div className="tray-cards" id="week-tray">
                {backlog.slice(0, 30).map((t) => (
                  <SortableTaskCard key={t.id} containerId="backlog" task={t} onOpen={ui.openTask} onPlan={planFor} planDays={planDays} project={t.project_id ? projectById.get(t.project_id) : undefined} />
                ))}
              </div>
            </SortableContext>
            {backlog.length === 0 && <div className="column-empty">Backlog is clear</div>}
          </DayColumn>
          {hasSprint ? (
          <DayColumn id="sprint-backlog" innerRef={laneRef} className={cx("lane", over === "sprint-backlog" && active && "drop-active")}>
            <div className="tray-head">
              <span className="section-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                <Rocket size={13} /> Sprint backlog · {week.sprint_backlog.length}
              </span>
              <button className="btn sm ghost" onClick={() => ui.navigate("sprint")}>
                Sprint <ArrowRight />
              </button>
            </div>
            <div className="faint" style={{ fontSize: "0.8571rem", padding: "0 4px" }}>
              Unscheduled sprint work — drag onto a day.
            </div>
            <SortableContext id="sprint-backlog" items={week.sprint_backlog.map((t) => t.id)} strategy={trayStrategy}>
              <div className="tray-cards">
                {week.sprint_backlog.map((t) => (
                  <SortableTaskCard key={t.id} containerId="sprint-backlog" task={t} onOpen={ui.openTask} onToggleDone={toggleDone} project={t.project_id ? projectById.get(t.project_id) : undefined} />
                ))}
              </div>
            </SortableContext>
            {week.sprint_backlog.length === 0 && <div className="column-empty">Everything in the sprint is scheduled</div>}
          </DayColumn>
          ) : null}
          </div>
        </div>
        <DragOverlay dropAnimation={{ duration: 160 }}>{active && <TaskCard task={active} overlay onOpen={() => {}} />}</DragOverlay>
      </DndContext>
      <div className="day-actions">
        <button
          className="btn ghost"
          disabled={rolling}
          aria-busy={rolling}
          title={`Moves unfinished tasks to ${rollTarget}, each on the same weekday. Daily and weekly routines keep their own weekday; slower ones (monthly, every other week) stay on their date; overdue work is spread over the workdays; nothing moves past its due date`}
          onClick={async () => {
            if (rolling) return;
            setRolling(true);
            try {
              const r = await api.rollOverWeek(week.week_start);
              invalidateTasks();
              const routines = r.kept_routines ?? [];
              const held = r.held ?? 0;
              const undo = r.undo ?? [];
              if (!r.moved && !held && !routines.length) {
                // nothing changed (also on a second click): no Undo, no deadline warning
                toast.success("Nothing to roll over");
                return;
              }
              const overdueLeft = r.past_due - held; // past_due counts the held ones too: say each task once
              const notes = [
                r.spread ? `${plural(r.spread, "overdue task", "overdue tasks")} spread over the workdays.` : "",
                r.past_due ? `${plural(r.past_due, "task", "tasks")} would pass ${r.past_due === 1 ? "its" : "their"} deadline: ${[held ? `${held} kept on the due day this week` : "", overdueLeft ? `${overdueLeft} left overdue` : ""].filter(Boolean).join(", ")}.` : "",
                routines.length ? `${plural(routines.length, "slower routine", "slower routines")} ${routines.length === 1 ? "stays" : "stay"} on ${routines.length === 1 ? "its" : "their"} own date (${routines.slice(0, 3).join(", ")}${routines.length > 3 ? "…" : ""}).` : "",
                r.cleared_times ? `${plural(r.cleared_times, "start time", "start times")} cleared${r.kept_times ? `; ${r.kept_times} repeating kept theirs` : ""}.` : "",
              ].filter(Boolean);
              const toastFn = r.past_due && undo.length ? toast.warning : toast.success;
              const where = r.target === "this_week" ? "this week" : "next week";
              // a week-wide change with the only Undo: it stays until dismissed, never a 4 s flash. The server
              // puts back only what is still as the roll-over left it (and each routine's own date)
              toastFn(r.moved ? `Moved ${plural(r.moved, "task", "tasks")} to ${where}` : held ? `Kept ${plural(held, "task", "tasks")} on the due day` : "Nothing moved", {
                duration: Infinity,
                description: notes.join(" ") || "Each keeps its weekday.",
                ...(undo.length ? { action: { label: "Undo", onClick: () => undoRollOver(undo) } } : {}),
              });
            } catch (e) {
              toast.error(errorText(e));
            } finally {
              setRolling(false);
            }
          }}
        >
          <CalendarCheck2 /> Roll unfinished to {rollTarget}
        </button>
      </div>
    </>
  );
}

/**
 * A disabled column is not registered with dnd-kit at all: a disabled droppable can still be
 * "closest" to a drag, and the drop would then land on a neighbouring day.
 */
/** "Monday 7 December": what a screen reader says for a day column (not the raw ISO date). */
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const dayName = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return `Day ${iso}`;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
};

const columnLabel = (id: string) => (id === "sprint-backlog" ? "Sprint backlog" : id === "backlog" ? "Backlog" : dayName(id));
const DRAG_A11Y = dragAccessibility(columnLabel);

function DayColumn({ id, className, disabled, innerRef, children }: { id: string; className?: string; disabled?: boolean; innerRef?: React.RefObject<HTMLElement | null>; children: React.ReactNode }) {
  const label = columnLabel(id);
  if (disabled)
    return (
      <section ref={innerRef as React.RefObject<HTMLElement>} className={cx("week-day", className)} aria-label={label} aria-disabled>
        {children}
      </section>
    );
  return <DroppableColumn id={id} className={className} label={label}>{children}</DroppableColumn>;
}

function DroppableColumn({ id, className, label, children }: { id: string; className?: string; label: string; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id });
  return (
    <section ref={setNodeRef} className={cx("week-day", className)} aria-label={label}>
      {children}
    </section>
  );
}

function WeekReviewPanel({ week, onPlanNext }: { week: Week; onPlanNext: () => void }) {
  const ui = useUi();
  const { data: r } = useQuery({ queryKey: ["week", week.week_start, "review"], queryFn: () => api.weekReview(week.week_start) });
  const [form, setForm] = useState({
    review_wins: week.plan.review_wins,
    review_lessons: week.plan.review_lessons,
    review_risks: week.plan.review_risks,
    review_next_focus: week.plan.review_next_focus,
  });
  // Typed text is kept: saved a moment after you stop, and when you switch tab or week.
  const autosave = useAutosave(form, async (f) => {
    await api.updateWeek(week.week_start, f);
    void queryClient.invalidateQueries({ queryKey: ["week"] });
  });
  if (!r) return <div className="faint">Loading…</div>;
  // No logged time is not a measurement: 0% "faster than estimated" would be nonsense.
  const accuracy = r.estimate_minutes && r.actual_minutes > 0 ? Math.round((r.actual_minutes / r.estimate_minutes) * 100) : null;
  const meetingShare = r.work_minutes ? Math.round((r.meeting_minutes / r.work_minutes) * 100) : 0;

  return (
    <div>
      <div className="kpis">
        <Kpi label="Completed" value={`${r.done}/${r.planned}`} sub={r.planned ? `${Math.round((r.done / r.planned) * 100)}% of planned` : "nothing planned"} />
        <Kpi label="Unfinished" value={String(r.open)} sub="roll over or drop" />
        <Kpi label="Meetings" value={formatMinutes(r.meeting_minutes)} sub={`${meetingShare}% of working hours`} />
        <Kpi label="Free for focus" value={formatMinutes(r.available_minutes)} sub={`of ${formatMinutes(r.work_minutes)} working`} />
        <Kpi label="Estimate accuracy" value={accuracy === null ? "—" : `${accuracy}%`} sub={accuracy === null ? "log time spent on tasks to see this" : accuracy > 115 ? "took longer than estimated" : accuracy < 85 ? "faster than estimated" : "on target"} />
      </div>
      {(r.missed_deadlines ?? []).length > 0 && (
        <section className="card panel missed-deadlines" aria-label="Missed deadlines" style={{ marginBottom: 14 }}>
          <h3>
            <AlarmClock size={16} /> Missed deadlines · {r.missed_deadlines!.length}
          </h3>
          <div className="faint" style={{ fontSize: "0.8929rem", marginBottom: 6 }}>
            Due this week and still open. Finish them, move the date, or drop them.
          </div>
          <div className="list">
            {r.missed_deadlines!.map((t) => (
              <TaskCard key={t.id} task={t} showSchedule onOpen={ui.openTask} />
            ))}
          </div>
        </section>
      )}
      <div className="grid-2">
        <section className="card panel">
          <h3>Meetings vs. focus</h3>
          <DayTimeChart days={week.days.map((d) => d.time)} />
        </section>
        <section className="card panel">
          <h3>
            <Target size={16} /> Objectives
          </h3>
          {r.objectives.length === 0 && <div className="faint">No objectives were set for this week.</div>}
          <ul className="priority-list">
            {r.objectives.map((o, i) => (
              <li key={i} className={cx(o.done && "done")}>
                <span className="p-num">{o.done ? "✓" : i + 1}</span>
                <span className="p-title">
                  {o.emoji && <span aria-hidden>{o.emoji} </span>}
                  {o.text}
                </span>
              </li>
            ))}
          </ul>
          <div className="divider" />
          <div className="faint" style={{ fontSize: "0.8929rem" }}>
            <strong style={{ color: "var(--text-2)" }}>Done:</strong> {r.done_titles.slice(0, 6).join(" · ") || "—"}
          </div>
          <div className="faint" style={{ fontSize: "0.8929rem", marginTop: 6 }}>
            <strong style={{ color: "var(--text-2)" }}>Open:</strong> {r.open_titles.slice(0, 6).join(" · ") || "—"}
          </div>
        </section>
      </div>
      <section className="card review-card">
        <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
          <h3 style={{ fontSize: "1.2143rem", fontWeight: 650 }}>Reflect</h3>
        </div>
        <GroundedDraft
          fetchDraft={() => api.draftWeekReview(week.week_start)}
          fields={[
            { key: "review_wins", label: "Wins", from: ["highlights"] },
            { key: "review_lessons", label: "Lessons", from: ["learnings"] },
            { key: "review_risks", label: "Risks & blockers", from: ["challenges"] },
            { key: "review_next_focus", label: "Next week's focus", from: ["next_focus"] },
          ]}
          onUse={(k, bullets) => setForm((f) => ({ ...f, [k]: appendBullets(f[k], bullets) }))}
        />
        <div className="review-grid">
          {(
            [
              ["review_wins", "Wins", "What moved the needle?"],
              ["review_lessons", "Lessons", "What would you do differently?"],
              ["review_risks", "Risks & blockers", "What could derail next week?"],
              ["review_next_focus", "Next week's focus", "The one thing that matters most"],
            ] as const
          ).map(([k, label, ph]) => (
            <label key={k}>
              {label}
              <textarea className="textarea" rows={3} placeholder={ph} value={form[k]} onChange={(e) => setForm({ ...form, [k]: e.target.value })} />
            </label>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
          <button
            className="btn primary"
            onClick={async () => {
              await api.updateWeek(week.week_start, { ...form, complete_review: true });
              autosave.markSaved();
              void queryClient.invalidateQueries({ queryKey: ["week"] });
              celebrate("week");
              toast.success("✨ Week reviewed", { description: "Now set next week's objectives." });
              onPlanNext();
            }}
          >
            <Sparkles /> Complete review & plan next week
          </button>
          <button
            className="btn ghost"
            onClick={async () => {
              await api.updateWeek(week.week_start, form);
              autosave.markSaved();
              toast("Saved");
            }}
          >
            Save draft
          </button>
          {week.plan.review_completed_at && <span className="chip green">Reviewed</span>}
        </div>
      </section>
    </div>
  );
}

export function Kpi({ label, value, sub, warn }: { label: string; value: string; sub?: string; warn?: boolean }) {
  return (
    <div className={cx("stat", warn && "warn")}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="faint" style={{ fontSize: "0.8571rem", marginTop: 2 }}>{sub}</div>}
    </div>
  );
}
