import {
  DndContext,
  type DragEndEvent,
  DragOverlay,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
} from "@dnd-kit/core";
import { horizontalListSortingStrategy, SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQuery } from "@tanstack/react-query";
import { AlarmClock, CalendarCheck2, ChevronDown, ChevronLeft, ChevronRight, ClipboardCheck, CalendarRange, Minimize2, NotebookPen, Rocket, Sparkles, Target, Printer } from "lucide-react";
import { printPage } from "../lib/printPage";
import { useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { DayTimeChart } from "../components/charts";
import { SortableTaskCard, TaskCard } from "../components/TaskCard";
import { DayColumn, DRAG_A11Y } from "../components/WeekColumn";
import { AddMeetingButton, MeetingsLine, ObjectivesRow, StatusStrip, WeekControls } from "../components/WeekParts";
import { TopicsPanel } from "../components/WeekTopics";
import { WeekLanes } from "../components/WeekLanes";
import { WeekTray } from "../components/WeekTray";
import { api } from "../lib/api";
import { celebrate } from "../lib/celebrate";
import { columnCoordinates, inputAwareCollision, laneCoordinates, refocusCard } from "../lib/dnd";
import { dropOutsideBoard } from "../lib/drop";
import { invalidateTasks, queryClient, useDebounced, useMoveTask, useProjectLookup, useSettings, useTaskCount, useTasks, useToggleDone, useWeek } from "../lib/queries";
import { useKeptField } from "../lib/useKeptField";
import { hasUnsavedWork } from "../lib/unsaved";
import { useCurrentDay } from "../lib/dayClock";
import { announceMove } from "../lib/bulk";
import { STATUS_LABEL, type Task, type TaskStatus, type Week } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { plural, undoRollOver } from "../lib/rollover";
import { addDays, clockTime, cx, formatMinutes, friendlyDate, isoDay, mondayOf, zonedInstant } from "../lib/util";
import { DayHandle } from "../components/DayHandle";
import { clampGridRem, columnTemplate, dayKind, dropOnCell, groupDayTasks, groupLanes, hiddenSummary, isFolded, isHidden, laneSummary, parseCellId, weekdayIndex, nextFreeHalfHour, statusCounts, type StripKey } from "../lib/weekModel";
import { SEGMENTS, setFocusMode, toggleFocusMode, useFocusMode, useMedia, useWeekPrefs } from "../lib/weekPrefs";
import "../styles/open-points.css";
import "../styles/planning.css";
import "../styles/week.css";
import { AddRow } from "./TodayView";
import { appendBullets, GroundedDraft } from "../components/GroundedDraft";
import { errorText } from "../lib/errors";
import { dayName } from "../components/WeekColumn";

type Tab = "plan" | "review";

/** 1280-1599px: the Topics panel is a bar under the days (see week.css), so its cards sort sideways. */
const TRAY_STRIP = "(min-width: 1280px) and (max-width: 1599px)";
/** 2200 CSS px and wider (a 4K monitor at 150%, a 32" at 100%): meetings open, weekend unfolded, full card meta. */
const WIDE = "(min-width: 2200px)";
/** Below this, "auto" folds even a busy weekend day (not today) so the workdays keep readable widths. */
const NARROW = "(max-width: 1599px)";
/** 3000 CSS px and wider: the Topics segments sit side by side. */
const ULTRA = "(min-width: 3000px)";
const CARDS_FILL = "(min-width: 1600px)";
/** The Lanes layout needs room for a status gutter and at least four days; narrower windows use Cards. */
const LANES_MIN = "(min-width: 1100px)";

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
  const { data: settings } = useSettings();
  const workdays = settings?.workdays ?? [0, 1, 2, 3, 4];
  const thisWeek = monday === mondayOf(clockDay);
  const range = `${fmt(monday)} – ${fmt(addDays(monday, 6))}`;
  const [prefs, setPrefs] = useWeekPrefs();
  const focusMode = useFocusMode();
  const lanesWide = useMedia(LANES_MIN);
  const lanesOn = tab === "plan" && prefs.layout === "lanes" && lanesWide;
  const cardsWide = useMedia(CARDS_FILL);
  const cardsFill = tab === "plan" && prefs.layout === "cards" && cardsWide;
  const [strip, setStrip] = useState<StripKey | null>(null);
  const { data: backlogTotal = 0 } = useTaskCount({ status: "backlog", plannable: true });
  const counts = useMemo(() => statusCounts(week?.days ?? [], clockDay, backlogTotal), [week, clockDay, backlogTotal]);
  useEffect(() => setStrip(null), [monday, tab]);

  // Esc clears the strip focus, then leaves Focus mode (a dialog, a menu or a drag in progress keeps its own Escape)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      if (document.querySelector('[role="dialog"], [role="menu"], .task-card.overlay')) return;
      if (strip) {
        setStrip(null);
        e.preventDefault();
      } else if (focusMode) {
        setFocusMode(false);
        e.preventDefault();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [strip, focusMode]);

  return (
    <div className={cx("page wide week-v2", prefs.density === "compact" && "wk-compact", focusMode && "wk-focus", (lanesOn || cardsFill) && "wk-lanes-page", cardsFill && "wk-cards-fill")}>
      <header className="wk-head">
        <div className="wk-title-row">
          <button className="btn icon sm ghost" aria-label="Previous week" onClick={() => setAnchor(addDays(monday, -7))}>
            <ChevronLeft />
          </button>
          <h1 className="page-title wk-title">{range}</h1>
          <button className="btn icon sm ghost" aria-label="Next week" onClick={() => setAnchor(addDays(monday, 7))}>
            <ChevronRight />
          </button>
          {thisWeek ? (
            <span className="chip accent wk-when">This week</span>
          ) : (
            <button className="btn sm" onClick={() => setAnchor(clockDay)}>
              This week
            </button>
          )}
          {!thisWeek && <span className="faint wk-when-note">{monday > mondayOf(clockDay) ? "Upcoming week" : "Past week"}</span>}
          {week?.sprint && (
            <span className="wk-sprint" title={week.sprint.goal ? `${week.sprint.name}: ${week.sprint.goal}` : week.sprint.name}>
              <Rocket size={14} /> <b>{week.sprint.name}</b>
              {week.sprint.goal && <span className="faint"> {week.sprint.goal}</span>}
            </span>
          )}
          {tab === "plan" && week && (
            <button className="btn sm ghost" title="Print this week, or save it as PDF" onClick={() => printPlan(week, range)}>
              <Printer /> Print
            </button>
          )}
          {tab === "plan" && <WeekControls prefs={prefs} set={setPrefs} focusMode={focusMode} onFocus={toggleFocusMode} anyOff={workdays.length < 7} />}
        </div>
        <div className="wk-sub-row">
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "plan"} onClick={() => setTab("plan")}>
              <CalendarRange /> Plan
            </button>
            <button role="tab" aria-selected={tab === "review"} onClick={() => setTab("review")}>
              <ClipboardCheck /> Weekly review
            </button>
          </div>
          {tab === "plan" && week && (
            <StatusStrip
              counts={counts}
              focus={strip}
              onFocus={setStrip}
              onOpenNew={() => {
                setPrefs({ segment: "new", panelCollapsed: false, panelHidden: false, segmentsOff: prefs.segmentsOff.filter((x) => x !== "new"), trayOpen: true });
                if (focusMode) setFocusMode(false);
              }}
            />
          )}
        </div>
      </header>
      {focusMode && (
        <button type="button" className="btn wk-exit-focus" onClick={() => setFocusMode(false)}>
          <Minimize2 /> Exit focus <kbd className="kbd">Esc</kbd>
        </button>
      )}
      {!week ? (
        <div className="faint">Loading…</div>
      ) : tab === "plan" ? (
        <>
          <ObjectivesRow key={week.week_start} week={week} />
          <WeekPlan week={week} today={clockDay} prefs={prefs} setPrefs={setPrefs} focusMode={focusMode} strip={strip} workdays={workdays} lanesOn={lanesOn} cardsFill={cardsFill} />
        </>
      ) : (
        <WeekReviewPanel key={week.week_start} week={week} onPlanNext={() => { setAnchor(addDays(monday, 7)); setTab("plan"); }} />
      )}
    </div>
  );
}

function printPlan(week: Week, range: string) {
  const box = (done: boolean | undefined) => (done ? "[x]" : "[ ]");
  printPage(`Week ${range}`, "", [
    { heading: "Objectives", list: week.plan.objectives.map((o) => `${box(o.done)} ${o.text}`) },
    ...week.days.map((d) => ({
      heading: friendlyDate(d.day),
      list: [...d.meetings.filter((m) => m.effective_status !== "skipped" && !m.source_cancelled).map((m) => `${clockTime(new Date(m.start_at))} ${m.title}`), ...d.tasks.map((t) => `${box(t.status === "done")} ${t.title}`)],
    })),
    { heading: "Notes", text: week.plan.notes },
  ]);
}

const fmt = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });

function WeekPlan({ week, today, prefs, setPrefs, focusMode, strip, workdays, lanesOn, cardsFill }: { cardsFill: boolean; lanesOn: boolean; week: Week; today: string; prefs: ReturnType<typeof useWeekPrefs>[0]; setPrefs: ReturnType<typeof useWeekPrefs>[1]; focusMode: boolean; strip: StripKey | null; workdays: number[] }) {
  const barMode = useMedia(TRAY_STRIP);
  const trayStrategy = barMode ? horizontalListSortingStrategy : verticalListSortingStrategy;
  const wide = useMedia(WIDE);
  const narrow = useMedia(NARROW) && !focusMode;
  const ultra = useMedia(ULTRA) && prefs.segmentColumns;
  const [trayOpen, setTrayOpen] = useState(false); // 1280-1599px only: the Topics bar at the bottom, open or closed
  const ui = useUi();
  const move = useMoveTask();
  const projectById = useProjectLookup();
  const { data: settings } = useSettings();
  const [active, setActive] = useState<Task | null>(null);
  const [rolling, setRolling] = useState(false); // a roll-over is in flight: the button waits for it
  // an old week rolls into the current one, never another past week
  const rollTarget = week.week_start < mondayOf(isoDay()) ? "this week" : "next week";
  const laneRef = useRef<HTMLElement | null>(null);
  const [collision] = useState(() => inputAwareCollision(() => (laneRef.current?.classList.contains("disabled") ? laneRef.current : null)));
  const [over, setOver] = useState<string | null>(null);
  const [peek, setPeek] = useState<string[]>([]); // folded days the user opened on their rail
  useEffect(() => setPeek([]), [week.week_start]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 60_000);
    return () => clearInterval(t);
  }, []);
  const toggleDone = useToggleDone();
  const setStatus = (t: Task, s: TaskStatus) => {
    if (s === "done") return toggleDone(t);
    move.mutate({ id: t.id, status: s }, { onSuccess: () => announceMove(t, s === "planned" ? "Back to planned" : `Marked ${STATUS_LABEL[s].toLowerCase()}`) });
  };
  const hasSprint = !!week.sprint;
  const density = prefs.density;

  // Topics: every list the panel shows (the grid itself comes from the week)
  const [q, setQ] = useState("");
  const dq = useDebounced(q.trim());
  const { data: backlogAll = [] } = useTasks({ status: "backlog", plannable: true, order: "newest", limit: 60, ...(dq ? { q: dq } : {}) });
  const { data: backlogTotal = 0 } = useTaskCount({ status: "backlog", plannable: true });
  const { data: inProgress = [] } = useTasks({ status: "in_progress", plannable: true, order: "due", limit: 100 });
  const { data: blocked = [] } = useTasks({ status: "blocked", plannable: true, order: "due", limit: 100 });
  const { data: done = [] } = useTasks({ status: "done", plannable: true, completed_since: zonedInstant(week.week_start, "00:00"), limit: 300 });
  const backlog = useMemo(() => {
    const taken = new Set([...week.sprint_backlog, ...week.days.flatMap((d) => d.tasks)].map((t) => t.id));
    return backlogAll.filter((t) => !taken.has(t.id));
  }, [backlogAll, week]);
  const columnIds = useMemo(() => [...week.days.map((d) => d.day), "backlog", ...(hasSprint ? ["sprint-backlog"] : [])], [week, hasSprint]);
  const gridRef = useRef<HTMLDivElement>(null);
  const visibleDays = useRef<string[]>([]);
  const cellOfTask = useMemo(() => {
    const m = new Map<string, string>();
    for (const d of week.days) {
      const g = groupLanes(d.tasks);
      for (const lane of ["active", "planned", "done"] as const) for (const t of g[lane]) m.set(t.id, `cell:${d.day}:${lane}`);
    }
    return m;
  }, [week]);
  const sideRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // 1280-1599px: the Topics bar sticks to the bottom. Tell the toaster how tall it is so a toast sits above it.
    const side = sideRef.current;
    const mq = window.matchMedia("(min-width: 1280px) and (max-width: 1599px)");
    const set = () => document.documentElement.style.setProperty("--week-bar", side && mq.matches ? `${side.offsetHeight}px` : "0px");
    set();
    if (!side) return () => document.documentElement.style.removeProperty("--week-bar");
    const ro = new ResizeObserver(set);
    ro.observe(side);
    mq.addEventListener("change", set);
    return () => {
      ro.disconnect();
      mq.removeEventListener("change", set);
      document.documentElement.style.removeProperty("--week-bar");
    };
  }, [focusMode, prefs.panelCollapsed]);
  useEffect(() => {
    // On narrow screens the grid scrolls sideways: bring today into view. Only the grid moves, and
    // only sideways: scrollIntoView would also scroll the page down to the tall day column.
    const grid = gridRef.current;
    const el = grid?.querySelector<HTMLElement>(".week-day.today");
    if (grid && el) grid.scrollLeft += el.getBoundingClientRect().left - grid.getBoundingClientRect().left - (grid.clientWidth - el.clientWidth) / 2;
  }, [week.week_start]);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, { coordinateGetter: lanesOn ? laneCoordinates(() => visibleDays.current, () => today) : columnCoordinates(() => columnIds), keyboardCodes: { start: ["Space"], cancel: ["Escape"], end: ["Space", "Enter"] } }),
  );
  const containerOf = (id: string) =>
    lanesOn && (parseCellId(id) || cellOfTask.has(id))
      ? (parseCellId(id) ? id : cellOfTask.get(id))
      : columnIds.includes(id)
      ? id
      : (week.days.find((d) => d.tasks.some((t) => t.id === id))?.day ?? (week.sprint_backlog.some((t) => t.id === id) ? "sprint-backlog" : backlog.some((t) => t.id === id) ? "backlog" : undefined));

  // "Plan for…" offers the days of the week on screen (not the real next eight days), past days left out
  const planDays = week.days.map((d) => d.day).filter((d) => d >= today);
  const planFor = (t: Task, day: string) => move.mutate({ id: t.id, scheduled_date: day }, { onSuccess: () => announceMove(t, `Planned for ${friendlyDate(day)}`) });

  const addMeeting = (day: string) => {
    const dayData = week.days.find((d) => d.day === day);
    const nowMin = day === today ? Number(clockTime(new Date(now)).slice(0, 2)) * 60 + Number(clockTime(new Date(now)).slice(3, 5)) : null;
    const time = nextFreeHalfHour(dayData?.meetings ?? [], settings?.work_start ?? "09:00", settings?.work_end ?? "17:00", nowMin, clockTime);
    ui.openScheduleMeeting({ day, time });
  };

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
    // a tray chip has its own drag id ("chip:<task>"): the task may also sit in the grid, and a chip dropped back on the tray changes nothing
    const rawId = String(e.active.id);
    const fromChip = rawId.startsWith("chip:");
    const id = fromChip ? rawId.slice(5) : rawId;
    const to = containerOf(String(e.over.id));
    if (fromChip && to === "backlog") return;
    const from = fromChip ? "tray" : containerOf(id);
    if (!to || to === from) return;
    if (collision.wasKeyboard()) refocusCard(id);
    const before = e.active.data.current?.task as Task | undefined;
    const cell = parseCellId(to);
    if (cell) {
      const plan = before ? dropOnCell(before, cell) : null;
      if (!plan) return;
      move.mutate({ id, ...plan }, { onSuccess: () => before && announceMove(before, `Moved to ${laneSummary(friendlyDate(cell.day), cell.lane)}`) });
      return;
    }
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

  // columns: workdays share the width (today 1.25x, past 0.85x); weekend days fold into a rail
  const peeked = (day: string) => peek.includes(day);
  const hiddenDays = week.days.filter((d) => isHidden({ day: d.day, workdays, mode: prefs.weekend, peek: peeked(d.day) }));
  const hiddenNote = hiddenSummary(hiddenDays);
  const cols = week.days.filter((d) => !hiddenDays.includes(d)).map((d) => {
    const open = d.tasks.some((t) => t.status !== "done") || d.meetings.length > 0;
    const folded = isFolded({ day: d.day, today, workdays, mode: prefs.weekend, busy: open, wide, narrow, peek: peek.includes(d.day) || ((parseCellId(over ?? "")?.day ?? over) === d.day && !!active) });
    return { d, folded, kind: dayKind(d.day, today), light: !workdays.includes(weekdayIndex(d.day)) && d.day !== today, w: prefs.dayWeights[weekdayIndex(d.day)] };
  });
  visibleDays.current = cols.map((c) => c.d.day);
  const gridStyle = { "--wk-cols": columnTemplate(cols), ...(cardsFill && prefs.gridRem ? { height: `${prefs.gridRem}rem` } : {}) } as React.CSSProperties;
  const showPanel = !focusMode && !prefs.panelHidden;
  const shownSegs = SEGMENTS.filter((x) => !prefs.segmentsOff.includes(x));
  const segment = shownSegs.includes(prefs.segment) ? prefs.segment : (shownSegs[0] ?? "new");

  const rollButton = (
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
  );
  return (
    <>
      <DndContext
        sensors={sensors}
        accessibility={{ ...DRAG_A11Y }}
        collisionDetection={collision.detect}
        onDragStart={(e) => {
          collision.track(e.activatorEvent);
          setActive((e.active.data.current?.task as Task) ?? null);
        }}
        onDragOver={(e) => setOver(e.over ? (containerOf(String(e.over.id)) ?? null) : null)}
        onDragEnd={onDragEnd}
        onDragCancel={() => setActive(null)}
      >
        {hiddenDays.length > 0 && hiddenNote && (
          <button type="button" className="wk-hidden-note" onClick={() => setPeek((p) => [...p, ...hiddenDays.map((d) => d.day)])} title="The weekend is hidden. Click to show it for now; change Weekend in the view options to keep it.">
            <CalendarRange /> {hiddenNote} · show
          </button>
        )}
        {lanesOn ? (
          <div className="week-layout lanes-mode">
            <WeekLanes
              cols={cols}
              today={today}
              now={now}
              prefs={prefs}
              setPrefs={setPrefs}
              over={over}
              dragging={!!active}
              strip={strip}
              gridRef={gridRef}
              openTask={ui.openTask}
              toggleDone={toggleDone}
              setStatus={setStatus}
              projectOf={(t) => (t.project_id ? projectById.get(t.project_id) : undefined)}
              addMeeting={addMeeting}
              peek={(d) => setPeek((x) => [...x, d])}
            />
            {showPanel && (
            <WeekTray
              week={week}
              data={{ backlog, backlogTotal, inProgress, blocked, done }}
              q={q}
              setQ={setQ}
              segment={segment}
              segments={shownSegs}
              setSegment={(s) => setPrefs({ segment: s })}
              open={prefs.trayOpen}
              setOpen={(o) => setPrefs({ trayOpen: o })}
              heightRem={prefs.trayRem}
              setHeightRem={(n) => setPrefs({ trayRem: n })}
              projectOf={(t) => (t.project_id ? projectById.get(t.project_id) : undefined)}
              openTask={ui.openTask}
              over={over === "backlog"}
              dragging={!!active}
              openBacklog={() => ui.navigate("backlog")}
              actions={rollButton}
            />
            )}
          </div>
        ) : (
        <div className={cx("week-layout", !showPanel && "no-panel", showPanel && prefs.panelCollapsed && "panel-collapsed", ultra && "ultra")}>
          <div className="week-grid" ref={gridRef} style={gridStyle} data-focus={strip ?? undefined}>
            {cols.map(({ d, folded, kind }, ci) => {
              const off = d.time.work_minutes === 0;
              const label = dayName(d.day);
              const open = d.tasks.filter((t) => t.status !== "done");
              const cls = cx("wk-day", d.day === today && "today", kind === "past" && "past", off && "off", folded && "folded", over === d.day && active && "drop-active");
              const wk = new Date(`${d.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });
              if (folded)
                return (
                  <DayColumn key={d.day} id={d.day} className={cls} style={{ gridColumn: ci + 1, gridRow: 1 }}>
                    <button
                      type="button"
                      className="wk-rail"
                      onClick={() => setPeek((p) => [...p, d.day])}
                      aria-label={`Show ${label}: ${plural(open.length, "open task", "open tasks")}${d.meetings.length ? `, ${plural(d.meetings.length, "meeting", "meetings")}${d.meetings.some((m) => m.note_id) ? ", with a note" : ""}` : ""}`}
                      title={`${label}: folded. Click to open; drop a task here to plan it for this day.`}
                    >
                      <span className="wd-name">{wk}</span>
                      <span className="wd-date">{Number(d.day.slice(8))}</span>
                      <span className={cx("wk-badge", open.length === 0 && "zero")}>{open.length}</span>
                      {d.meetings.some((m) => m.note_id) && <NotebookPen className="wk-note" aria-hidden />}
                    </button>
                    <SortableContext id={d.day} items={[]} strategy={verticalListSortingStrategy}>
                      <span />
                    </SortableContext>
                  </DayColumn>
                );
              const meetShare = d.time.work_minutes ? Math.min(1, d.time.meeting_minutes / d.time.work_minutes) : 0;
              const planShare = d.time.work_minutes ? Math.min(1 - meetShare, d.planned_minutes / d.time.work_minutes) : 0;
              const over_ = d.planned_minutes > d.capacity_minutes;
              const g = groupDayTasks(d.tasks);
              const doneCollapsed = prefs.collapsedDone.includes(d.day);
              const showDone = !prefs.hideDone && g.done.length > 0;
              const shown = [...g.active, ...(showDone && !doneCollapsed ? g.done : [])];
              const card = (t: Task) => (
                <SortableTaskCard
                  key={t.id}
                  containerId={d.day}
                  task={t}
                  look="week"
                  density={density}
                  fullMeta={wide && density === "comfortable"}
                  overdue={kind === "past" && t.status !== "done"}
                  onOpen={ui.openTask}
                  onToggleDone={toggleDone}
                  onSetStatus={setStatus}
                  project={t.project_id ? projectById.get(t.project_id) : undefined}
                />
              );
              return (
                <DayColumn key={d.day} id={d.day} className={cls} style={{ gridColumn: ci + 1, gridRow: 1 }}>
                  <div className="wd-head">
                    <span className="wd-name">{wk}</span>
                    <span className="wd-date">{Number(d.day.slice(8))}</span>
                    <AddMeetingButton label={`Add a meeting on ${label}`} onClick={() => addMeeting(d.day)} />
                  </div>
                  {!off && (
                    <>
                      <div className="wd-load" title={`Meetings ${formatMinutes(d.time.meeting_minutes)} · planned ${formatMinutes(d.planned_minutes)} · capacity ${formatMinutes(d.capacity_minutes)}`}>
                        <i style={{ width: `${meetShare * 100}%`, background: "var(--series-2)" }} />
                        <i style={{ width: `${planShare * 100}%`, background: over_ ? "var(--red)" : "var(--series-1)", marginLeft: meetShare && planShare ? 2 : 0 }} />
                      </div>
                      <div className="wd-stats" title={`Planned work / capacity after meetings and buffer. Meetings: ${formatMinutes(d.time.meeting_minutes)}`}>
                        <span style={over_ ? { color: "var(--red-text)", fontWeight: 600 } : undefined}>
                          {formatMinutes(d.planned_minutes)} / {formatMinutes(d.capacity_minutes)}
                        </span>
                        {d.meetings.length > 0 && <span> · {d.meetings.length} mtg</span>}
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
                  <MeetingsLine meetings={d.meetings} expandedByDefault={wide} now={now} onAdd={() => addMeeting(d.day)} />
                  <SortableContext id={d.day} items={shown.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                    {g.active.map(card)}
                    {showDone && (
                      <div className="wk-done-group">
                        <button
                          type="button"
                          className="wk-done-head"
                          aria-expanded={!doneCollapsed}
                          onClick={() => setPrefs({ collapsedDone: doneCollapsed ? prefs.collapsedDone.filter((x) => x !== d.day) : [...prefs.collapsedDone, d.day] })}
                        >
                          <ChevronDown className={cx(doneCollapsed && "closed")} /> Done · {g.done.length}
                        </button>
                        {!doneCollapsed && g.done.map(card)}
                      </div>
                    )}
                  </SortableContext>
                  <AddRow placeholder="Add" defaults={{ scheduled_date: d.day }} />
                </DayColumn>
              );
            })}
            {cols.slice(0, -1).map((c, i) => {
              const n = cols[i + 1]!;
              if (c.folded || n.folded) return null;
              return (
                <DayHandle
                  key={`dh-${c.d.day}`}
                  left={c.d.day}
                  right={n.d.day}
                  weights={prefs.dayWeights}
                  setWeights={(w) => setPrefs({ dayWeights: w })}
                  els={() => [gridRef.current?.querySelector(`.week-day[data-day="${c.d.day}"]`) ?? null, gridRef.current?.querySelector(`.week-day[data-day="${n.d.day}"]`) ?? null] as [HTMLElement | null, HTMLElement | null]}
                  className="in-cards"
                  style={{ gridColumn: i + 1, gridRow: 1 }}
                />
              );
            })}
            {cardsFill && <GridHeightHandle rem={prefs.gridRem} set={(n) => setPrefs({ gridRem: n })} gridRef={gridRef} />}
          </div>
          {showPanel && (
            <TopicsPanel
              week={week}
              data={{ backlog, backlogTotal, inProgress, blocked, done }}
              q={q}
              setQ={setQ}
              segment={segment}
              segments={shownSegs}
              setSegment={(s) => setPrefs({ segment: s })}
              columns={ultra}
              collapsed={prefs.panelCollapsed && !barMode}
              setCollapsed={(c) => setPrefs({ panelCollapsed: c })}
              trayOpen={trayOpen}
              setTrayOpen={setTrayOpen}
              gridRef={gridRef}
              laneRef={laneRef}
              sideRef={sideRef}
              over={over}
              dragging={!!active}
              strategy={trayStrategy}
              planDays={planDays}
              onPlan={planFor}
              onToggleDone={toggleDone}
              onSetStatus={setStatus}
              projectOf={(t) => (t.project_id ? projectById.get(t.project_id) : undefined)}
              density={density}
              fullMeta={wide && density === "comfortable"}
            />
          )}
        </div>
        )}
        <DragOverlay dropAnimation={{ duration: 160 }}>{active && <TaskCard task={active} overlay look="week" density={density} onOpen={() => {}} />}</DragOverlay>
      </DndContext>
      {(!lanesOn || !showPanel) && rollButton}
    </>
  );
}

/** Cards: the grid fills the window; this handle under it makes it shorter (a rem height, kept). Double-click fills again. */
function GridHeightHandle({ rem, set, gridRef }: { rem: number | null; set: (n: number | null) => void; gridRef: React.RefObject<HTMLDivElement | null> }) {
  const unit = () => parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
  const cur = () => (gridRef.current ? gridRef.current.getBoundingClientRect().height / unit() : 40);
  return (
    <div
      role="separator"
      aria-orientation="horizontal"
      tabIndex={0}
      aria-label="Resize the height of the days"
      title="Drag to make the days shorter or taller. Double-click to fill the window."
      className="wk-gridhandle"
      onDoubleClick={() => set(null)}
      onKeyDown={(e) => {
        if (e.key === "ArrowUp" || e.key === "ArrowDown") {
          e.preventDefault();
          set(clampGridRem((rem ?? cur()) + (e.key === "ArrowUp" ? -2 : 2)));
        } else if (e.key === "Enter" || e.key === "Home") set(null);
      }}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        const y0 = e.clientY;
        const h0 = cur();
        const move = (ev: PointerEvent) => set(clampGridRem(h0 + (ev.clientY - y0) / unit()));
        const end = () => {
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", end);
          el.removeEventListener("pointercancel", end);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", end);
        el.addEventListener("pointercancel", end);
      }}
    >
      <span aria-hidden />
    </div>
  );
}

function WeekReviewPanel({ week, onPlanNext }: { week: Week; onPlanNext: () => void }) {
  const ui = useUi();
  const { data: r } = useQuery({ queryKey: ["week", week.week_start, "review"], queryFn: () => api.weekReview(week.week_start) });
  // Typed text is kept: saved a moment after you stop, and sent again if that fails.
  const fields = {
    review_wins: useKeptField("week.review_wins", week.week_start, week.plan.review_wins),
    review_lessons: useKeptField("week.review_lessons", week.week_start, week.plan.review_lessons),
    review_risks: useKeptField("week.review_risks", week.week_start, week.plan.review_risks),
    review_next_focus: useKeptField("week.review_next_focus", week.week_start, week.plan.review_next_focus),
  };
  const flushAll = () => Promise.all(Object.values(fields).map((f) => f.flush()));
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
          onUse={(k, bullets) => fields[k].change(appendBullets(fields[k].value, bullets))}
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
              <textarea className="textarea" rows={3} placeholder={ph} ref={fields[k].ref} value={fields[k].value} onChange={(e) => fields[k].change(e.target.value)} onBlur={() => void fields[k].flush()} />
            </label>
          ))}
        </div>
        <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
          <button
            className="btn primary"
            onClick={async () => {
              await flushAll();
              try {
                await api.updateWeek(week.week_start, { complete_review: true });
              } catch (e) {
                toast.error(errorText(e));
                return;
              }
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
              await flushAll(); // a field that fails says so itself
              if (!hasUnsavedWork()) toast("Saved");
            }}
          >
            Save draft
          </button>
          <button
            className="btn ghost"
            title="Print the review, or save it as PDF"
            onClick={() =>
              printPage(`Weekly review, week of ${week.week_start}`, `${r.done} of ${r.planned} planned tasks done`, [
                { heading: "Objectives", list: r.objectives.map((o) => `${o.done ? "[x]" : "[ ]"} ${o.text}`) },
                { heading: "Wins", text: fields.review_wins.value },
                { heading: "Lessons", text: fields.review_lessons.value },
                { heading: "Risks & blockers", text: fields.review_risks.value },
                { heading: "Next week's focus", text: fields.review_next_focus.value },
                { heading: "Done", list: r.done_titles },
                { heading: "Open", list: r.open_titles },
              ])
            }
          >
            <Printer /> Print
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
