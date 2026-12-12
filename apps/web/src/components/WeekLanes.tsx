import { useDroppable } from "@dnd-kit/core";
import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { AlarmClock, ChevronDown, Plus } from "lucide-react";
import { type CSSProperties, type RefObject, useEffect, useRef, useState } from "react";
import { AddRow } from "../views/TodayView";
import type { Project, Task, TaskStatus, WeekDay } from "../lib/types";
import { cx, formatMinutes, friendlyDate } from "../lib/util";
import { DayHandle } from "./DayHandle";
import { cellId, columnTemplate, weekdayIndex, type DayKind, groupLanes, type Lane, LANE_LABEL, LANES, laneTotals, resizeRows, type RowWeights } from "../lib/weekModel";
import type { WeekPrefs } from "../lib/weekPrefs";
import { SortableTaskCard } from "./TaskCard";
import { dayName } from "./WeekColumn";
import { AddMeetingButton, MeetingsLine } from "./WeekParts";
import { StateGlyph } from "./WeekCard";

export interface LaneCol {
  d: WeekDay;
  folded: boolean;
  kind: DayKind;
  light: boolean;
}

export interface WeekLanesProps {
  cols: LaneCol[];
  today: string;
  now: number;
  prefs: WeekPrefs;
  setPrefs: (p: Partial<WeekPrefs>) => void;
  /** The cell (or tray) the pointer is over during a drag. */
  over: string | null;
  dragging: boolean;
  strip: string | null;
  gridRef: RefObject<HTMLDivElement | null>;
  openTask: (id: string) => void;
  toggleDone: (t: Task) => void;
  setStatus: (t: Task, s: TaskStatus) => void;
  projectOf: (t: Task) => Project | undefined;
  addMeeting: (day: string) => void;
  peek: (day: string) => void;
}

const LANE_GLYPH: Record<Lane, "in_progress" | "planned" | "done"> = { active: "in_progress", planned: "planned", done: "done" };
const ROW_AT: Record<Lane, number> = { active: 2, planned: 4, done: 6 };
const weekdayShort = (iso: string) => new Date(`${iso}T12:00:00Z`).toLocaleDateString(undefined, { weekday: "short", timeZone: "UTC" });

/** One cell of the grid: a day in a status row. It takes drops (the day and the status follow the cell) and scrolls on its own. */
function LaneCell({ col, day, lane, tasks, kind, folded, doneFolded, over, dragging, today, p }: { col: number; day: string; lane: Lane; tasks: Task[]; kind: DayKind; folded: boolean; doneFolded: boolean; over: boolean; dragging: boolean; today: string; p: WeekLanesProps }) {
  const id = cellId(day, lane);
  const { setNodeRef } = useDroppable({ id });
  const label = `${dayName(day)}, ${LANE_LABEL[lane]}`;
  const countOnly = folded || (lane === "done" && doneFolded);
  return (
    <div
      ref={setNodeRef}
      role="group"
      aria-label={label}
      data-cell={id}
      data-lane-row={lane}
      style={{ gridColumn: col, gridRow: ROW_AT[lane] }}
      className={cx("wkl-cell", `lane-${lane}`, kind === "past" && "past", day === today && "today", over && dragging && "drop-active", countOnly && "count-only", tasks.length === 0 && "empty")}
    >
      {tasks.length > 0 && (
        <span className="wkl-count" aria-hidden title={`${tasks.length} ${LANE_LABEL[lane].toLowerCase()}`}>
          {tasks.length}
        </span>
      )}
      <SortableContext id={id} items={countOnly ? [] : tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
        <div className="wkl-scroll">
          {countOnly ? (
            tasks.length > 0 && !folded ? (
              <span className="wkl-folded-note">{tasks.length} done</span>
            ) : null
          ) : (
            tasks.map((t) => (
              <SortableTaskCard
                key={t.id}
                containerId={id}
                task={t}
                look="week"
                lane
                density={p.prefs.density}
                overdue={kind === "past" && t.status !== "done"}
                onOpen={p.openTask}
                onToggleDone={p.toggleDone}
                onSetStatus={p.setStatus}
                project={t.project_id ? p.projectOf(t) : undefined}
              />
            ))
          )}
        </div>
      </SortableContext>
    </div>
  );
}

/** The day's header: weekday and date, capacity on one line, meetings on one line, and the add buttons. */
function DayHead({ col, at, today, now, p, adding, setAdding }: { col: LaneCol; at: number; today: string; now: number; p: WeekLanesProps; adding: boolean; setAdding: (v: boolean) => void }) {
  const { d, kind } = col;
  const off = d.time.work_minutes === 0;
  const label = dayName(d.day);
  const meetShare = d.time.work_minutes ? Math.min(1, d.time.meeting_minutes / d.time.work_minutes) : 0;
  const planShare = d.time.work_minutes ? Math.min(1 - meetShare, d.planned_minutes / d.time.work_minutes) : 0;
  const overCap = d.planned_minutes > d.capacity_minutes;
  const dues = d.due ?? [];
  return (
    <div className={cx("wkl-dayhead", kind, d.day === today && "today", off && "off")} data-day={d.day} role="group" aria-label={`${label}: header`} style={{ gridColumn: at, gridRow: 1 }}>
      <div className="wkl-daytop">
        <span className="wd-name">{weekdayShort(d.day)}</span>
        <span className="wd-date">{Number(d.day.slice(8))}</span>
        {d.day === today && <span className="wkl-today-pill">Today</span>}
        <span className="wkl-day-actions">
          <button type="button" className="btn icon sm ghost wkl-add" aria-label={`Add a task on ${label}`} title={`Add a task on ${label}`} aria-expanded={adding} onClick={() => setAdding(!adding)}>
            <Plus />
          </button>
          <AddMeetingButton label={`Add a meeting on ${label}`} onClick={() => p.addMeeting(d.day)} />
        </span>
      </div>
      {!off && (
        <div className="wkl-load" title={`Meetings ${formatMinutes(d.time.meeting_minutes)} · planned ${formatMinutes(d.planned_minutes)} · capacity ${formatMinutes(d.capacity_minutes)}`}>
          <span className="wkl-bar" aria-hidden>
            <i style={{ width: `${meetShare * 100}%`, background: "var(--series-2)" }} />
            <i style={{ width: `${planShare * 100}%`, background: overCap ? "var(--red)" : "var(--series-1)" }} />
          </span>
          <span className="wkl-stats" style={overCap ? { color: "var(--red-text)", fontWeight: 600 } : undefined}>
            {formatMinutes(d.planned_minutes)} / {formatMinutes(d.capacity_minutes)}
          </span>
        </div>
      )}
      <MeetingsLine meetings={d.meetings} expandedByDefault={false} now={now} onAdd={() => p.addMeeting(d.day)} />
      {dues.length > 0 && (
        <div className="wkl-dues" aria-label={`Due on ${friendlyDate(d.day)}`}>
          <AlarmClock aria-hidden />
          {dues.slice(0, 2).map((t) => (
            <button key={t.id} type="button" className={cx("wkl-due", d.day < today && "late")} title={`Due ${friendlyDate(d.day)}: ${t.title}`} onClick={() => p.openTask(t.id)}>
              {t.title}
            </button>
          ))}
          {dues.length > 2 && <span className="faint">+{dues.length - 2}</span>}
        </div>
      )}
      {adding && (
        <div
          className="wkl-add-row"
          onKeyDown={(e) => {
            if (e.key === "Escape") {
              e.stopPropagation();
              setAdding(false);
            }
          }}
          onBlur={(e) => {
            if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setAdding(false);
          }}
        >
          <AddRow placeholder={`Add a task on ${label}`} defaults={{ scheduled_date: d.day }} autoFocus />
        </div>
      )}
    </div>
  );
}

/**
 * The Lanes layout: a grid of status rows (In progress, Planned, Done) by day columns. Rows line up across all the days, the
 * grid fills the height it is given, and every cell scrolls by itself. The divider between two rows is draggable (and has arrow keys).
 */
export function WeekLanes(p: WeekLanesProps) {
  const { cols, prefs, setPrefs } = p;
  const [adding, setAdding] = useState<string | null>(null);
  const [live, setLive] = useState<RowWeights | null>(null);
  const rows = live ?? prefs.laneRows;
  const doneFolded = prefs.doneRowFolded;
  const localGrid = useRef<HTMLDivElement>(null);
  const grid = (p.gridRef as RefObject<HTMLDivElement>) ?? localGrid;
  const totals = laneTotals(cols.map((c) => c.d));
  const blocked = cols.reduce((n, c) => n + c.d.tasks.filter((t) => t.status === "blocked").length, 0);
  const byDay = new Map(cols.map((c) => [c.d.day, groupLanes(c.d.tasks.filter((t) => !(prefs.hideDone && t.status === "done")))]));

  const rowHeight = (lane: Lane) => grid.current?.querySelector<HTMLElement>(`.wkl-cell[data-lane-row="${lane}"]`)?.getBoundingClientRect().height ?? 0;

  /** Dividers sit between Planned/In progress and Done/Planned. */
  const divider = (upper: Lane, lower: Lane) => {
    const name = `Resize the ${LANE_LABEL[upper]} and ${LANE_LABEL[lower]} rows`;
    const commit = (w: RowWeights) => setPrefs({ laneRows: w });
    const nudge = (dy: number) => commit(resizeRows(prefs.laneRows, upper, lower, rowHeight(upper), rowHeight(lower), dy));
    return (
      <div
        className={cx("wkl-divider", upper === "active" ? "d1" : "d2")}
        role="separator"
        aria-orientation="horizontal"
        aria-label={name}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={Math.round((rows[upper] / (rows[upper] + rows[lower])) * 100)}
        title={`${name}: drag, or use the arrow keys. Double-click to reset.`}
        tabIndex={0}
        onDoubleClick={() => setPrefs({ laneRows: { ...prefs.laneRows, [upper]: upper === "active" ? 1 : 1.4, [lower]: lower === "done" ? 0.6 : 1.4 } })}
        onKeyDown={(e) => {
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            nudge(e.key === "ArrowUp" ? -32 : 32);
          }
        }}
        onPointerDown={(e) => {
          e.preventDefault();
          const el = e.currentTarget;
          el.setPointerCapture(e.pointerId);
          const y0 = e.clientY;
          const up = rowHeight(upper);
          const low = rowHeight(lower);
          const base = prefs.laneRows;
          let last = base;
          const move = (ev: PointerEvent) => {
            last = resizeRows(base, upper, lower, up, low, ev.clientY - y0);
            setLive(last);
          };
          const end = () => {
            el.removeEventListener("pointermove", move);
            el.removeEventListener("pointerup", end);
            el.removeEventListener("pointercancel", end);
            setLive(null);
            commit(last);
          };
          el.addEventListener("pointermove", move);
          el.addEventListener("pointerup", end);
          el.addEventListener("pointercancel", end);
        }}
      >
        <span aria-hidden />
      </div>
    );
  };

  // keep the template in step when the number of days changes
  useEffect(() => setAdding(null), [cols.length]);

  const rowTrack = (lane: Lane) => (lane === "done" && doneFolded ? "2.6rem" : `minmax(3.25rem, ${rows[lane]}fr)`);
  const style = {
    "--wkl-cols": columnTemplate(cols.map((c) => ({ folded: c.folded, kind: c.kind, light: c.light, w: prefs.dayWeights[weekdayIndex(c.d.day)] }))),
    "--wkl-rows": `auto ${rowTrack("active")} 0.5rem ${rowTrack("planned")} 0.5rem ${rowTrack("done")}`,
  } as CSSProperties;

  const overCell = p.over?.startsWith("cell:") ? p.over : null;

  return (
    <div className="wkl-wrap" data-focus={p.strip ?? undefined}>
      <div className="wkl-grid" ref={grid} style={style} role="group" aria-label="Week by day and status">
        <div className="wkl-corner" aria-hidden />
        {cols.map((c, i) =>
          c.folded ? (
            <button key={c.d.day} type="button" style={{ gridColumn: i + 2, gridRow: 1 }} className={cx("wkl-rail", c.d.day === p.today && "today")} onClick={() => p.peek(c.d.day)} aria-label={`Show ${dayName(c.d.day)}: ${c.d.tasks.filter((t) => t.status !== "done").length} open`} title={`${dayName(c.d.day)}: folded. Click to open; drop a task on a row to plan it for this day.`}>
              <span className="wd-name">{weekdayShort(c.d.day)}</span>
              <span className="wd-date">{Number(c.d.day.slice(8))}</span>
            </button>
          ) : (
            <DayHead key={c.d.day} col={c} at={i + 2} today={p.today} now={p.now} p={p} adding={adding === c.d.day} setAdding={(v) => setAdding(v ? c.d.day : null)} />
          ),
        )}

        {LANES.flatMap((lane) => [
          <div key={`h-${lane}`} className={cx("wkl-rowhead", `lane-${lane}`)} role="rowheader" style={{ gridColumn: 1, gridRow: ROW_AT[lane] }}>
            <span className="wkl-rowicon">
              <StateGlyph state={LANE_GLYPH[lane]} size={16} />
            </span>
            <span className="wkl-rowname">{LANE_LABEL[lane]}</span>
            <span className="wkl-rowtotal" title={`${totals[lane]} this week`}>
              {totals[lane]}
            </span>
            {lane === "active" && blocked > 0 && (
              <span className="wkl-rowblocked" title={`${blocked} blocked, shown with the others in progress`}>
                {blocked} blocked
              </span>
            )}
            {lane === "done" && (
              <button type="button" className="wkl-fold" aria-expanded={!doneFolded} aria-label={doneFolded ? "Show the Done row" : "Fold the Done row"} title={doneFolded ? "Show the Done row" : "Fold the Done row"} onClick={() => setPrefs({ doneRowFolded: !doneFolded })}>
                <ChevronDown className={cx(doneFolded && "closed")} />
              </button>
            )}
          </div>,
          ...cols.map((c, i) => <LaneCell key={`${c.d.day}-${lane}`} col={i + 2} day={c.d.day} lane={lane} tasks={byDay.get(c.d.day)![lane]} kind={c.kind} folded={c.folded} doneFolded={doneFolded} over={overCell === cellId(c.d.day, lane)} dragging={p.dragging} today={p.today} p={p} />),
        ])}
        {divider("active", "planned")}
        {divider("planned", "done")}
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
              els={() => [grid.current?.querySelector(`.wkl-dayhead[data-day="${c.d.day}"]`) ?? null, grid.current?.querySelector(`.wkl-dayhead[data-day="${n.d.day}"]`) ?? null] as [HTMLElement | null, HTMLElement | null]}
              className="in-lanes"
              style={{ gridColumn: i + 2, gridRow: "1 / -1" }}
            />
          );
        })}
      </div>
    </div>
  );
}

