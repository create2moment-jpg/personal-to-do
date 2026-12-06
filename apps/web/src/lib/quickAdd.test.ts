import { describe, expect, it } from "vitest";
import { whereItWent } from "./quickAdd";
import type { Task } from "./types";
import { addDays, isoDay } from "./util";

const task = (scheduled_date: string | null) => ({ scheduled_date }) as Task;

describe("where an added task went", () => {
  it("says nothing when it stays in the list it was typed into", () => {
    expect(whereItWent(task(null), {})).toBeNull();
    expect(whereItWent(task("2026-12-08"), { scheduled_date: "2026-12-08" })).toBeNull();
  });
  it("names the day it moved to, and where to look", () => {
    expect(whereItWent(task(isoDay()), {})).toEqual({ label: "Added to Today", view: "today" });
    expect(whereItWent(task(addDays(isoDay(), 1)), {})).toEqual({ label: "Added to Tomorrow", view: "upcoming" });
    expect(whereItWent(task(addDays(isoDay(), 3)), { scheduled_date: isoDay() })?.view).toBe("upcoming");
  });
});
