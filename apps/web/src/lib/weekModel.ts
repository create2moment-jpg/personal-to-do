import type { Meeting, Task, TaskStatus } from "./types";

/**
 * Pure logic behind the Week view: how a day's tasks are grouped and ordered, what the status strip counts,
 * which days fold into a rail, how wide each column is, and when the next free half-hour of a day is.
 */

export type CardState = "in_progress" | "blocked" | "planned" | "done";
/** A state the status strip can focus. "new" is not a card state: its chip opens the Topics panel. */
export type StripKey = "new" | "in_progress" | "blocked" | "planned" | "done" | "overdue";
export type WeekendMode = "auto" | "show" | "fold" | "hide";
export type DayKind = "past" | "today" | "future";

export const STATE_RANK: Record<CardState, number> = { in_progress: 0, blocked: 1, planned: 2, done: 3 };

/** The state a card is drawn in. A task still in the backlog that sits on a day counts as planned. */
export function cardState(task: Pick<Task, "status">): CardState {
  return task.status === "in_progress" || task.status === "blocked" || task.status === "done" ? task.status : "planned";
}

/** A day's tasks: active ones In progress, Blocked, Planned (manual order kept inside a group), then the done ones. */
export function groupDayTasks(tasks: readonly Task[]): { active: Task[]; done: Task[]; all: Task[] } {
  const indexed = tasks.map((t, i) => ({ t, i, r: STATE_RANK[cardState(t)] }));
  indexed.sort((a, b) => a.r - b.r || a.i - b.i);
  const all = indexed.map((x) => x.t);
  return { active: all.filter((t) => t.status !== "done"), done: all.filter((t) => t.status === "done"), all };
}

export interface StatusCounts {
  new: number;
  in_progress: number;
  blocked: number;
  planned: number;
  done: number;
  overdue: number;
}

/** What the status strip shows for the week on screen. `newCount` is the number of topics not planned yet. */
export function statusCounts(days: readonly { day: string; tasks: readonly Task[] }[], today: string, newCount: number): StatusCounts {
  const c: StatusCounts = { new: newCount, in_progress: 0, blocked: 0, planned: 0, done: 0, overdue: 0 };
  for (const d of days)
    for (const t of d.tasks) {
      const s = cardState(t);
      c[s] += 1;
      if (s !== "done" && d.day < today) c.overdue += 1;
    }
  return c;
}

/** Monday = 0 ... Sunday = 6, from a YYYY-MM-DD string (no time zone involved). */
export function weekdayIndex(iso: string): number {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  return (new Date(Date.UTC(y, m - 1, d)).getUTCDay() + 6) % 7;
}

export const dayKind = (day: string, today: string): DayKind => (day < today ? "past" : day === today ? "today" : "future");

export interface FoldInput {
  day: string;
  today: string;
  workdays: readonly number[];
  mode: WeekendMode;
  /** The day has an open task or a meeting. */
  busy: boolean;
  /** Wide screens unfold the weekend in "auto". */
  wide?: boolean;
  /** Below 1600px (outside focus mode) "auto" folds a busy weekend day too, unless it is today: seven columns don't fit. */
  narrow?: boolean;
  /** The day the user clicked open on the rail, or that a drag hovers over. */
  peek?: boolean;
}

/** Only a day outside the working days folds. Auto: it stays open when it holds open work, a meeting, or is today. */
export function isFolded(i: FoldInput): boolean {
  if (i.workdays.includes(weekdayIndex(i.day))) return false;
  if (i.peek) return false;
  if (i.mode === "show") return false;
  if (i.mode === "fold" || i.mode === "hide") return true;
  if (i.day === i.today || i.wide) return false;
  return !i.busy || !!i.narrow;
}

/** "Hide": a day outside the working days is not drawn at all (its tasks stay planned there), unless the user peeks. */
export function isHidden(i: Pick<FoldInput, "day" | "workdays" | "mode" | "peek">): boolean {
  return i.mode === "hide" && !i.peek && !i.workdays.includes(weekdayIndex(i.day));
}

/** "Weekend: 2 tasks, 1 meeting" for the days that are hidden but hold open work; null when there is nothing to warn about. */
export function hiddenSummary(days: readonly { tasks: readonly { status: string }[]; meetings: readonly unknown[] }[]): string | null {
  const tasks = days.reduce((n, d) => n + d.tasks.filter((t) => t.status !== "done").length, 0);
  const meetings = days.reduce((n, d) => n + d.meetings.length, 0);
  if (!tasks && !meetings) return null;
  const parts = [tasks ? `${tasks} ${tasks === 1 ? "task" : "tasks"}` : "", meetings ? `${meetings} ${meetings === 1 ? "meeting" : "meetings"}` : ""].filter(Boolean);
  return `Weekend: ${parts.join(", ")}`;
}

export const COLUMN_WEIGHT = { today: 1.25, past: 0.85, future: 1 } as const;
/** An unfolded weekend day that is not today is usually light: it gets a smaller share. */
export const LIGHT_WEIGHT = 0.7;
/** Smallest a workday column gets (rem); a past day may be a little narrower. The grid scrolls inside itself below that. */
export const MIN_COLUMN_REM = 12;
/** Past days and an unfolded weekend day (usually light) may be narrower. */
export const MIN_PAST_REM = 9.5;
export const RAIL_REM = 3.5;

/** `grid-template-columns` for the week: workdays share the width (today 1.25x, past days 0.85x), folded days are a rail. */
export function columnTemplate(cols: readonly { folded: boolean; kind: DayKind; light?: boolean; w?: number }[]): string {
  return cols
    .map((c) => {
      if (c.folded) return `${RAIL_REM}rem`;
      const min = c.kind === "past" || c.light ? MIN_PAST_REM : MIN_COLUMN_REM;
      const fr = (c.light ? LIGHT_WEIGHT : COLUMN_WEIGHT[c.kind]) * (c.w ?? 1);
      // a column the user narrowed may go below the usual minimum: the handle never lets it vanish (see MIN_DAY_PX)
      return `minmax(${c.w && c.w < 1 ? Math.min(min, 6) : min}rem, ${Math.round(fr * 1000) / 1000}fr)`;
    })
    .join(" ");
}

const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number) as [number, number];
  return h * 60 + m;
};
const toHHMM = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * The next free half-hour inside working hours: at or after `nowMinutes` (for today), never inside a meeting.
 * Falls back to the start of the working day when nothing is free.
 */
export function nextFreeHalfHour(meetings: readonly Pick<Meeting, "start_at" | "end_at" | "all_day">[], workStart: string, workEnd: string, nowMinutes: number | null, clock: (iso: string) => string): string {
  const start = toMin(workStart);
  const end = toMin(workEnd);
  const busy = meetings
    .filter((m) => !m.all_day)
    .map((m) => {
      const s = toMin(clock(m.start_at));
      let e = toMin(clock(m.end_at));
      if (e <= s) e = 24 * 60;
      return [s, e] as const;
    });
  let t = Math.max(start, nowMinutes === null ? start : Math.ceil(nowMinutes / 30) * 30);
  t = Math.ceil(t / 30) * 30;
  while (t + 30 <= end) {
    const hit = busy.find(([s, e]) => t < e && t + 30 > s);
    if (!hit) return toHHMM(t);
    t = Math.ceil(hit[1] / 30) * 30;
  }
  return toHHMM(start);
}

/** "3 meetings · 2h" for a collapsed meetings line. */
export function meetingsSummary(count: number, minutes: number, fmt: (m: number) => string): string {
  return `${count} ${count === 1 ? "meeting" : "meetings"}${minutes > 0 ? ` · ${fmt(minutes)}` : ""}`;
}

/** Tasks finished in [start, end): grouped by day (newest day first, newest first inside a day). `dayOf` names the local day. */
export function groupDoneByDay(tasks: readonly Task[], dayOf: (iso: string) => string, startDay: string, endDay: string): { day: string; tasks: Task[] }[] {
  const by = new Map<string, Task[]>();
  for (const t of tasks) {
    if (t.status !== "done" || !t.completed_at) continue;
    const d = dayOf(t.completed_at);
    if (d < startDay || d >= endDay) continue;
    by.set(d, [...(by.get(d) ?? []), t]);
  }
  return [...by.entries()]
    .sort((a, b) => (a[0] < b[0] ? 1 : -1))
    .map(([day, list]) => ({ day, tasks: list.sort((a, b) => (a.completed_at! < b.completed_at! ? 1 : -1)) }));
}

/** Tags shown on a card: the first one and "+N" for the rest (all of them on a wide screen). */
export function tagSummary(tags: readonly string[], all: boolean): { shown: string[]; more: number } {
  if (all || tags.length <= 1) return { shown: [...tags], more: 0 };
  return { shown: tags.slice(0, 1), more: tags.length - 1 };
}

/** Estimate text: "~45m" while nothing is logged, "35m / 1h 30m" once time has been spent. */
export function estimateText(estimate: number | null, actual: number, fmt: (m: number) => string): string | null {
  if (estimate === null) return actual > 0 ? fmt(actual) : null;
  return actual > 0 ? `${fmt(actual)} / ${fmt(estimate)}` : `~${fmt(estimate)}`;
}

/** Due chip: only when overdue or due within three days. */
export function dueChip(due: string | null, today: string, addDays: (iso: string, n: number) => string): "overdue" | "soon" | null {
  if (!due) return null;
  if (due < today) return "overdue";
  return due <= addDays(today, 3) ? "soon" : null;
}

/* ------------------------------------------------------------------ Lanes layout: a status x day grid */

/** The rows of the Lanes layout. "active" is In progress and Blocked together (a blocked card keeps its own look and label). */
export type Lane = "active" | "planned" | "done";
export const LANES: readonly Lane[] = ["active", "planned", "done"];
export const LANE_LABEL: Record<Lane, string> = { active: "In progress", planned: "Planned", done: "Done" };

export const laneOf = (task: Pick<Task, "status">): Lane => {
  const s = cardState(task);
  return s === "done" ? "done" : s === "planned" ? "planned" : "active";
};

/** The status a task gets when it is dropped on a row. */
export const laneStatus = (lane: Lane): TaskStatus => (lane === "active" ? "in_progress" : lane === "done" ? "done" : "planned");

/** A day's tasks split into the three rows; manual order is kept, a blocked card follows the ones in progress. */
export function groupLanes(tasks: readonly Task[]): Record<Lane, Task[]> {
  const g: Record<Lane, Task[]> = { active: [], planned: [], done: [] };
  for (const t of tasks) g[laneOf(t)].push(t);
  g.active.sort((a, b) => Number(cardState(a) === "blocked") - Number(cardState(b) === "blocked"));
  return g;
}

/** A cell of the grid is a droppable with an id of its own: `cell:2026-12-09:active`. */
export const cellId = (day: string, lane: Lane) => `cell:${day}:${lane}`;
export function parseCellId(id: string): { day: string; lane: Lane } | null {
  const m = /^cell:(\d{4}-\d{2}-\d{2}):(active|planned|done)$/.exec(id);
  return m ? { day: m[1]!, lane: m[2] as Lane } : null;
}

export interface Drop {
  scheduled_date: string;
  status?: TaskStatus;
}

/**
 * What a drop on a cell changes. The day always follows the cell; the status follows the row when it differs from the task's
 * own row (a task that is not planned yet, i.e. a backlog topic, always gets the row's status). Null: nothing would change.
 */
export function dropOnCell(task: Pick<Task, "status" | "scheduled_date">, to: { day: string; lane: Lane }): Drop | null {
  const from = task.status === "backlog" ? null : laneOf(task);
  const dayChanged = task.scheduled_date !== to.day;
  const laneChanged = from !== to.lane;
  if (!dayChanged && !laneChanged) return null;
  return { scheduled_date: to.day, ...(laneChanged ? { status: laneStatus(to.lane) } : {}) };
}

/** Relative heights (fr) of the rows. */
export type RowWeights = Record<Lane, number>;
export const DEFAULT_ROWS: RowWeights = { active: 1, planned: 1.4, done: 0.6 };
export const ROW_WEIGHT = { min: 0.2, max: 6 } as const;

export function sanitizeRows(v: unknown): RowWeights {
  const o = (v && typeof v === "object" ? v : {}) as Record<string, unknown>;
  const pick = (k: Lane) => {
    const n = o[k];
    return typeof n === "number" && Number.isFinite(n) && n >= ROW_WEIGHT.min && n <= ROW_WEIGHT.max ? Math.round(n * 100) / 100 : DEFAULT_ROWS[k];
  };
  return { active: pick("active"), planned: pick("planned"), done: pick("done") };
}

/**
 * Drag the divider between two neighbouring rows by `deltaPx`: the two share their combined weight in proportion to
 * their new heights; neither gets smaller than `minPx`. The other row is untouched. `upperPx` / `lowerPx` are their heights now.
 */
export function resizeRows(w: RowWeights, upper: Lane, lower: Lane, upperPx: number, lowerPx: number, deltaPx: number, minPx = 48): RowWeights {
  const total = upperPx + lowerPx;
  if (!(total > 0)) return w;
  const lo = Math.min(minPx, total / 2);
  const nu = Math.min(total - lo, Math.max(lo, upperPx + deltaPx));
  const sum = w[upper] + w[lower];
  const a = Math.round(((sum * nu) / total) * 100) / 100;
  const b = Math.round((sum - a) * 100) / 100;
  return sanitizeRows({ ...w, [upper]: a, [lower]: b });
}

/** The tray's height in rem: kept between a single row and most of a screen. */
export const TRAY_REM = { min: 3, max: 40, def: 9 } as const;
export const clampTray = (n: unknown): number => (typeof n === "number" && Number.isFinite(n) ? Math.min(TRAY_REM.max, Math.max(TRAY_REM.min, Math.round(n * 2) / 2)) : TRAY_REM.def);

/** "Wed 9 Dec, In progress": what a drop is announced as. */
export const laneSummary = (dayLabel: string, lane: Lane) => `${dayLabel}, ${LANE_LABEL[lane]}`;

/** How many tasks of each row a day holds, and the week's total per row. */
export function laneTotals(days: readonly { tasks: readonly Task[] }[]): Record<Lane, number> {
  const t: Record<Lane, number> = { active: 0, planned: 0, done: 0 };
  for (const d of days) for (const task of d.tasks) t[laneOf(task)] += 1;
  return t;
}

/* ---- Adjustable day widths: a multiplier per weekday (Mon = 0), 1 = the automatic share ---- */
export const DAY_W = { min: 0.35, max: 4 } as const;
export const DEFAULT_DAY_WEIGHTS: readonly number[] = [1, 1, 1, 1, 1, 1, 1];
export const MIN_DAY_PX = 96;

/** Seven finite multipliers inside the allowed range; anything else is the automatic share. */
export function sanitizeDayWeights(v: unknown): number[] {
  const a = Array.isArray(v) ? v : [];
  return DEFAULT_DAY_WEIGHTS.map((d, i) => {
    const n = Number(a[i]);
    return Number.isFinite(n) && a[i] !== null && a[i] !== "" ? Math.min(DAY_W.max, Math.max(DAY_W.min, Math.round(n * 1000) / 1000)) : d;
  });
}

/** The two neighbouring days `l` and `r` (weekday indexes) trade width: `dx` px moves the border, each keeps MIN_DAY_PX. */
export function resizeDayPair(weights: readonly number[], l: number, r: number, pxL: number, pxR: number, dx: number): number[] {
  const out = sanitizeDayWeights(weights);
  if (pxL <= 0 || pxR <= 0) return out;
  const d = Math.min(Math.max(dx, MIN_DAY_PX - pxL), pxR - MIN_DAY_PX);
  const nl = (out[l]! * (pxL + d)) / pxL;
  const nr = (out[r]! * (pxR - d)) / pxR;
  out[l] = Math.min(DAY_W.max, Math.max(DAY_W.min, Math.round(nl * 1000) / 1000));
  out[r] = Math.min(DAY_W.max, Math.max(DAY_W.min, Math.round(nr * 1000) / 1000));
  return out;
}

/** The Cards layout's own height in rem: null fills the window. */
export const GRID_REM = { min: 18, max: 200 } as const;
export const clampGridRem = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? Math.min(GRID_REM.max, Math.max(GRID_REM.min, Math.round(v * 2) / 2)) : null);
