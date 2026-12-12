import { describe, expect, it } from "vitest";
import type { Task } from "./types";
import { clampTray, DEFAULT_ROWS, dropOnCell, groupLanes, laneOf, laneStatus, laneTotals, parseCellId, cellId, resizeRows, sanitizeRows } from "./weekModel";
import { clampGridRem, resizeDayPair, sanitizeDayWeights, hiddenSummary, isHidden, cardState, columnTemplate, dueChip, estimateText, groupDayTasks, groupDoneByDay, isFolded, nextFreeHalfHour, statusCounts, tagSummary, weekdayIndex } from "./weekModel";

const task = (id: string, status: Task["status"], extra: Partial<Task> = {}): Task => ({ id, title: id, status, completed_at: null, ...extra }) as Task;

describe("groupDayTasks", () => {
  it("orders In progress, Blocked, Planned, then Done and keeps the manual order inside a group", () => {
    const g = groupDayTasks([task("p1", "planned"), task("d1", "done"), task("b1", "blocked"), task("i1", "in_progress"), task("p2", "planned"), task("i2", "in_progress")]);
    expect(g.all.map((t) => t.id)).toEqual(["i1", "i2", "b1", "p1", "p2", "d1"]);
    expect(g.active.map((t) => t.id)).toEqual(["i1", "i2", "b1", "p1", "p2"]);
    expect(g.done.map((t) => t.id)).toEqual(["d1"]);
  });
  it("treats a backlog task on a day as planned", () => expect(cardState({ status: "backlog" })).toBe("planned"));
});

describe("statusCounts", () => {
  const days = [
    { day: "2026-12-07", tasks: [task("a", "planned"), task("b", "done")] },
    { day: "2026-12-09", tasks: [task("c", "in_progress"), task("d", "blocked"), task("e", "planned")] },
  ];
  it("counts states, and overdue as open work on days before today", () => {
    expect(statusCounts(days, "2026-12-09", 4)).toEqual({ new: 4, in_progress: 1, blocked: 1, planned: 2, done: 1, overdue: 1 });
  });
  it("has no overdue in a future week", () => expect(statusCounts(days, "2026-12-01", 0).overdue).toBe(0));
});

describe("isFolded", () => {
  const base = { today: "2026-12-09", workdays: [0, 1, 2, 3, 4], mode: "auto" as const, busy: false };
  it("never folds a workday", () => expect(isFolded({ ...base, day: "2026-12-09", mode: "fold" })).toBe(false));
  it("folds an empty weekend day in auto, and unfolds one with open work", () => {
    expect(isFolded({ ...base, day: "2026-12-12" })).toBe(true);
    expect(isFolded({ ...base, day: "2026-12-12", busy: true })).toBe(false);
  });
  it("keeps today open when it is a weekend day, and honours show / fold / peek / wide", () => {
    expect(isFolded({ ...base, day: "2026-12-12", today: "2026-12-12" })).toBe(false);
    expect(isFolded({ ...base, day: "2026-12-12", mode: "show" })).toBe(false);
    expect(isFolded({ ...base, day: "2026-12-12", mode: "fold", busy: true })).toBe(true);
    expect(isFolded({ ...base, day: "2026-12-12", peek: true })).toBe(false);
    expect(isFolded({ ...base, day: "2026-12-12", wide: true })).toBe(false);
    expect(isFolded({ ...base, day: "2026-12-12", busy: true, narrow: true })).toBe(true);
    expect(isFolded({ ...base, day: "2026-12-12", today: "2026-12-12", busy: true, narrow: true })).toBe(false);
  });
});

describe("columnTemplate", () => {
  it("gives an unfolded weekend day a smaller share", () => expect(columnTemplate([{ folded: false, kind: "future", light: true }])).toBe("minmax(9.5rem, 0.7fr)"));
  it("gives today 1.25x, past days 0.85x and a folded day a rail", () => {
    const t = columnTemplate([
      { folded: false, kind: "past" },
      { folded: false, kind: "today" },
      { folded: false, kind: "future" },
      { folded: true, kind: "future" },
    ]);
    expect(t).toBe("minmax(9.5rem, 0.85fr) minmax(12rem, 1.25fr) minmax(12rem, 1fr) 3.5rem");
  });
});

describe("misc", () => {
  it("weekdayIndex is Monday-based", () => {
    expect(weekdayIndex("2026-12-07")).toBe(0);
    expect(weekdayIndex("2026-12-13")).toBe(6);
  });
  it("finds the next free half-hour", () => {
    const clock = (iso: string) => iso.slice(11, 16);
    const m = [{ start_at: "x T09:00", end_at: "x T10:30", all_day: false }].map((x) => ({ ...x, start_at: "2026-12-09T09:00", end_at: "2026-12-09T10:30" }));
    expect(nextFreeHalfHour(m, "09:00", "17:00", null, clock)).toBe("10:30");
    expect(nextFreeHalfHour([], "09:00", "17:00", 12 * 60 + 10, clock)).toBe("12:30");
    expect(nextFreeHalfHour([], "09:00", "17:00", 18 * 60, clock)).toBe("09:00");
  });
  it("shortens tags and estimates, and picks due chips", () => {
    expect(tagSummary(["a", "b", "c"], false)).toEqual({ shown: ["a"], more: 2 });
    expect(tagSummary(["a", "b", "c"], true)).toEqual({ shown: ["a", "b", "c"], more: 0 });
    const f = (m: number) => `${m}m`;
    expect(estimateText(45, 0, f)).toBe("~45m");
    expect(estimateText(60, 35, f)).toBe("35m / 60m");
    const add = (_: string, n: number) => `+${n}`;
    expect(dueChip("2026-12-01", "2026-12-09", add)).toBe("overdue");
    expect(dueChip(null, "2026-12-09", add)).toBeNull();
  });
  it("groups done tasks by day inside the range, newest first", () => {
    const dayOf = (iso: string) => iso.slice(0, 10);
    const g = groupDoneByDay(
      [task("a", "done", { completed_at: "2026-12-08T10:00" }), task("b", "done", { completed_at: "2026-12-09T08:00" }), task("c", "done", { completed_at: "2026-12-09T12:00" }), task("o", "done", { completed_at: "2026-12-20T12:00" })],
      dayOf,
      "2026-12-07",
      "2026-12-14",
    );
    expect(g.map((x) => [x.day, x.tasks.map((t) => t.id)])).toEqual([
      ["2026-12-09", ["c", "b"]],
      ["2026-12-08", ["a"]],
    ]);
  });
});

describe("hide weekend", () => {
  it("hides only non-working days, unless peeked", () => {
    const b = { workdays: [0, 1, 2, 3, 4], mode: "hide" as const };
    expect(isHidden({ ...b, day: "2026-12-12" })).toBe(true);
    expect(isHidden({ ...b, day: "2026-12-09" })).toBe(false);
    expect(isHidden({ ...b, day: "2026-12-12", peek: true })).toBe(false);
    expect(isHidden({ ...b, mode: "auto" as never, day: "2026-12-12" })).toBe(false);
  });
  it("summarises what a hidden weekend holds", () => {
    expect(hiddenSummary([{ tasks: [{ status: "planned" }, { status: "done" }], meetings: [1] }, { tasks: [{ status: "planned" }], meetings: [] }])).toBe("Weekend: 2 tasks, 1 meeting");
    expect(hiddenSummary([{ tasks: [{ status: "done" }], meetings: [] }])).toBeNull();
  });
});


const mk = (status: string, extra: Record<string, unknown> = {}) => ({ id: `t-${status}-${Math.random()}`, status, scheduled_date: "2026-12-09", ...extra }) as unknown as import("./types").Task;

describe("Lanes: grouping", () => {
  it("maps statuses onto the three rows: blocked rides with in progress", () => {
    expect(laneOf({ status: "in_progress" })).toBe("active");
    expect(laneOf({ status: "blocked" })).toBe("active");
    expect(laneOf({ status: "planned" })).toBe("planned");
    expect(laneOf({ status: "backlog" })).toBe("planned");
    expect(laneOf({ status: "done" })).toBe("done");
    expect(laneStatus("active")).toBe("in_progress");
    expect(laneStatus("planned")).toBe("planned");
    expect(laneStatus("done")).toBe("done");
  });
  it("groups a day's tasks keeping order, blocked after in-progress", () => {
    const a = mk("blocked");
    const b = mk("in_progress");
    const c = mk("planned");
    const d = mk("done");
    const g = groupLanes([a, b, c, d]);
    expect(g.active).toEqual([b, a]);
    expect(g.planned).toEqual([c]);
    expect(g.done).toEqual([d]);
  });
  it("counts the week per row", () => {
    expect(laneTotals([{ tasks: [mk("planned"), mk("blocked")] }, { tasks: [mk("done"), mk("planned")] }])).toEqual({ active: 1, planned: 2, done: 1 });
  });
  it("cell ids round-trip", () => {
    expect(parseCellId(cellId("2026-12-09", "active"))).toEqual({ day: "2026-12-09", lane: "active" });
    expect(parseCellId("2026-12-09")).toBeNull();
    expect(parseCellId("cell:2026-12-09:blocked")).toBeNull();
  });
});

describe("Lanes: what a drop changes", () => {
  it("changes only the day when the row is the same", () => {
    expect(dropOnCell(mk("planned"), { day: "2026-12-10", lane: "planned" })).toEqual({ scheduled_date: "2026-12-10" });
  });
  it("changes the day and the status across rows", () => {
    expect(dropOnCell(mk("planned"), { day: "2026-12-10", lane: "active" })).toEqual({ scheduled_date: "2026-12-10", status: "in_progress" });
    expect(dropOnCell(mk("in_progress"), { day: "2026-12-09", lane: "done" })).toEqual({ scheduled_date: "2026-12-09", status: "done" });
    expect(dropOnCell(mk("done"), { day: "2026-12-09", lane: "planned" })).toEqual({ scheduled_date: "2026-12-09", status: "planned" });
  });
  it("leaves a blocked task blocked when it moves inside the In progress row", () => {
    expect(dropOnCell(mk("blocked"), { day: "2026-12-11", lane: "active" })).toEqual({ scheduled_date: "2026-12-11" });
  });
  it("does nothing when the day and row are the same", () => {
    expect(dropOnCell(mk("blocked"), { day: "2026-12-09", lane: "active" })).toBeNull();
  });
  it("a backlog topic always gets the row's status and the day", () => {
    expect(dropOnCell(mk("backlog", { scheduled_date: null }), { day: "2026-12-09", lane: "planned" })).toEqual({ scheduled_date: "2026-12-09", status: "planned" });
    expect(dropOnCell(mk("in_progress", { scheduled_date: null }), { day: "2026-12-09", lane: "active" })).toEqual({ scheduled_date: "2026-12-09" });
  });
});

describe("Lanes: row heights", () => {
  it("keeps good values, falls back field by field", () => {
    expect(sanitizeRows(undefined)).toEqual(DEFAULT_ROWS);
    expect(sanitizeRows({ active: 2, planned: 0, done: NaN })).toEqual({ active: 2, planned: DEFAULT_ROWS.planned, done: DEFAULT_ROWS.done });
  });
  it("dragging a divider moves weight between two neighbours and keeps their sum", () => {
    const w = resizeRows(DEFAULT_ROWS, "active", "planned", 200, 280, 80);
    expect(w.active + w.planned).toBeCloseTo(DEFAULT_ROWS.active + DEFAULT_ROWS.planned, 1);
    expect(w.active).toBeGreaterThan(DEFAULT_ROWS.active);
    expect(w.done).toBe(DEFAULT_ROWS.done);
  });
  it("never shrinks a row below the minimum", () => {
    const w = resizeRows(DEFAULT_ROWS, "planned", "done", 300, 100, 5000, 48);
    expect(w.done / (w.planned + w.done)).toBeCloseTo(48 / 400, 1);
    const v = resizeRows(DEFAULT_ROWS, "planned", "done", 300, 100, -5000, 48);
    expect(v.planned / (v.planned + v.done)).toBeCloseTo(48 / 400, 1);
  });
  it("ignores a drag when the rows have no height", () => {
    expect(resizeRows(DEFAULT_ROWS, "active", "planned", 0, 0, 40)).toEqual(DEFAULT_ROWS);
  });
  it("clamps the tray height", () => {
    expect(clampTray(1)).toBe(3);
    expect(clampTray(500)).toBe(40);
    expect(clampTray(12.2)).toBe(12);
    expect(clampTray("x")).toBe(9);
  });
});

describe("adjustable day widths", () => {
  it("sanitises to seven multipliers inside the range", () => {
    expect(sanitizeDayWeights(undefined)).toEqual([1, 1, 1, 1, 1, 1, 1]);
    expect(sanitizeDayWeights([2, "x", 99, 0, null, 0.5])).toEqual([2, 1, 4, 0.35, 1, 0.5, 1]);
  });
  it("trades width between two neighbours and keeps a minimum", () => {
    const w = resizeDayPair([1, 1, 1, 1, 1, 1, 1], 0, 1, 400, 400, 100);
    expect(w[0]).toBeCloseTo(1.25, 2);
    expect(w[1]).toBeCloseTo(0.75, 2);
    const hard = resizeDayPair([1, 1, 1, 1, 1, 1, 1], 0, 1, 400, 400, 9999);
    expect(hard[1]).toBe(0.35);
    expect(hard[2]).toBe(1);
  });
  it("feeds the column template and clamps the grid height", () => {
    expect(columnTemplate([{ folded: false, kind: "future", w: 2 }])).toBe("minmax(12rem, 2fr)");
    expect(clampGridRem(3)).toBe(18);
    expect(clampGridRem("x")).toBeNull();
  });
});
