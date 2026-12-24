import { describe, expect, it, vi } from "vitest";
import { addDays, debounce, formatMinutes } from "./util";

describe("util", () => {
  it("formats minutes", () => {
    expect(formatMinutes(null)).toBe("–");
    expect(formatMinutes(45)).toBe("45m");
    expect(formatMinutes(120)).toBe("2h");
    expect(formatMinutes(90)).toBe("1h 30m");
  });

  it("adds days across month boundaries", () => {
    expect(addDays("2026-11-30", 1)).toBe("2026-12-01");
    expect(addDays("2026-03-01", -1)).toBe("2026-02-28");
  });

  it("debounce flush runs the pending call exactly once", () => {
    vi.useFakeTimers();
    const fn = vi.fn();
    const d = debounce(fn, 100);
    d("a");
    d("b");
    d.flush();
    vi.advanceTimersByTime(200);
    expect(fn).toHaveBeenCalledTimes(1);
    expect(fn).toHaveBeenCalledWith("b");
    vi.useRealTimers();
  });
});

describe("ordering and labels", () => {
  it("computes midpoint positions", async () => {
    const { positionBetween } = await import("./util");
    expect(positionBetween(undefined, undefined)).toBe(1);
    expect(positionBetween(1, 2)).toBe(1.5);
    expect(positionBetween(undefined, 3)).toBe(2);
    expect(positionBetween(4, undefined)).toBe(5);
  });

  it("labels relative days", async () => {
    const { relativeDay } = await import("./util");
    expect(relativeDay("2026-11-24", "2026-11-24")).toBe("Today");
    expect(relativeDay("2026-11-25", "2026-11-24")).toBe("Tomorrow");
    expect(relativeDay("2026-11-23", "2026-11-24")).toBe("Yesterday");
    expect(relativeDay("2026-12-10", "2026-12-06")).toBe("Thu 10 Dec");
  });

  it("writes days the one friendly way", async () => {
    const { friendlyDate } = await import("./util");
    expect(friendlyDate("2026-12-10", "2026-12-06")).toBe("Thu 10 Dec");
    expect(friendlyDate("2027-01-04", "2026-12-06")).toBe("Mon 4 Jan 2027"); // another year says so
  });
});

describe("workspace time zone", () => {
  it("computes dates, mondays and zoned instants", async () => {
    const u = await import("./util");
    u.setWorkspaceTimeZone("Europe/Berlin");
    expect(u.isoDay(new Date("2026-11-24T23:30:00Z"))).toBe("2026-11-25"); // already Wednesday in Berlin
    expect(u.mondayOf("2026-11-26")).toBe("2026-11-23");
    expect(u.zonedInstant("2026-11-24", "09:00")).toBe("2026-11-24T08:00:00.000Z"); // CET = UTC+1
    expect(u.zonedInstant("2026-07-01", "09:00")).toBe("2026-07-01T07:00:00.000Z"); // CEST = UTC+2
    u.setWorkspaceTimeZone(undefined);
  });
});

describe("wordDiff", () => {
  it("marks additions and deletions", async () => {
    const { wordDiff } = await import("./util");
    const d = wordDiff("fix the bug", "fix the flaky bug now");
    expect(d.filter((p) => p.kind === "add").map((p) => p.text.trim()).join(" ")).toContain("flaky");
    expect(d.map((p) => (p.kind === "del" ? "" : p.text)).join("")).toBe("fix the flaky bug now");
  });
});

describe("workspace clock helpers", () => {
  it("greets by the workspace hour, not the browser's", async () => {
    const u = await import("./util");
    const at = new Date("2026-12-06T16:54:00Z"); // 17:54 Berlin, 01:54 Tokyo (next day), 08:54 Los Angeles
    u.setWorkspaceTimeZone("Europe/Berlin");
    expect(u.workspaceHour(at)).toBe(17);
    expect(u.greeting(at)).toBe("Good evening");
    u.setWorkspaceTimeZone("Asia/Tokyo");
    expect(u.workspaceHour(at)).toBe(1);
    expect(u.greeting(at)).toBe("Working late");
    expect(u.isoDay(at)).toBe("2026-12-07");
    u.setWorkspaceTimeZone("America/Los_Angeles");
    expect(u.greeting(at)).toBe("Good morning");
    expect(u.workspaceMinutes(at)).toBe(8 * 60 + 54);
    u.setWorkspaceTimeZone(undefined);
  });

  it("finds the next workday and builds local dates from ISO strings", async () => {
    const { nextWorkday, dateFromIso } = await import("./util");
    expect(nextWorkday("2026-12-11", [0, 1, 2, 3, 4])).toBe("2026-12-14"); // Friday -> Monday
    expect(nextWorkday("2026-12-06", [0, 1, 2, 3, 4])).toBe("2026-12-07"); // Sunday -> Monday
    expect(nextWorkday("2026-12-07", [0, 2, 4])).toBe("2026-12-09");
    expect(nextWorkday("2026-12-07", [0])).toBe("2026-12-14");
    const d = dateFromIso("2026-12-31");
    expect([d.getFullYear(), d.getMonth(), d.getDate()]).toEqual([2026, 11, 31]);
  });
});

describe("date formatters", () => {
  it("are built once per time zone and language, and follow a change of either at once", async () => {
    const u = await import("./util");
    const Real = Intl.DateTimeFormat;
    let built = 0;
    Intl.DateTimeFormat = class extends Real {
      constructor(...args: ConstructorParameters<typeof Real>) {
        super(...args);
        built++;
      }
    } as typeof Real;
    try {
      const at = new Date("2026-03-01T23:30:00Z");
      const all = () => [u.isoDay(at), u.clockTime(at), u.workspaceHour(at), u.zonedInstant("2026-03-02", "09:00")];
      u.setWorkspaceTimeZone("Europe/Vienna");
      expect(all()).toEqual(["2026-03-02", "00:30", 0, "2026-03-02T08:00:00.000Z"]);
      const first = built;
      for (let i = 0; i < 200; i++) all();
      expect(built).toBe(first);
      u.setWorkspaceTimeZone("Asia/Tokyo");
      expect(all()).toEqual(["2026-03-02", "08:30", 8, "2026-03-02T00:00:00.000Z"]);
      const tokyo = built;
      vi.stubGlobal("navigator", { language: "de-AT" });
      u.clockTime(at);
      expect(built).toBe(tokyo + 1); // another language: a formatter of its own
      u.setWorkspaceTimeZone("Europe/Vienna");
      vi.unstubAllGlobals();
      expect(all()).toEqual(["2026-03-02", "00:30", 0, "2026-03-02T08:00:00.000Z"]);
    } finally {
      vi.unstubAllGlobals();
      Intl.DateTimeFormat = Real;
      u.setWorkspaceTimeZone(undefined);
    }
  });
});
