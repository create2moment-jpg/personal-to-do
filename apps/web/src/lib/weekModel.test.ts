import { describe, expect, it } from "vitest";
import type { Task } from "./types";
import { hiddenSummary, isHidden, cardState, columnTemplate, dueChip, estimateText, groupDayTasks, groupDoneByDay, isFolded, nextFreeHalfHour, statusCounts, tagSummary, weekdayIndex } from "./weekModel";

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
