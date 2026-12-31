import { describe, expect, it } from "vitest";
import { planSteps } from "./goalSteps";
import type { Task } from "./types";

const WEEK = [0, 1, 2, 3, 4];
const t = (id: string, scheduled_date: string | null = null, status = "backlog") => ({ id, scheduled_date, status }) as Task;

describe("planSteps", () => {
  // 2027-01-06 is a Wednesday
  it("spreads the suggested tasks over the coming workdays", () => {
    const p = planSteps([t("a"), t("b"), t("c")], 2, "2027-01-06", "2027-03-31", WEEK);
    expect(p.suggested).toBe(2);
    expect(p.days.slice(0, 2)).toEqual(["2027-01-06", "2027-01-08"]); // of Wed, Thu, Fri, Mon, Tue
  });
  it("counts what has a day already and offers what was left behind first", () => {
    const p = planSteps([t("a"), t("late", "2027-01-04", "planned"), t("set", "2027-01-07", "planned"), t("done", null, "done"), t("stuck", null, "blocked")], 2, "2027-01-06", "2027-03-31", WEEK);
    expect([p.planned, p.suggested, p.tasks.map((x) => x.id)]).toEqual([1, 1, ["late", "a"]]);
  });
  it("offers no day after the end of the goal", () => {
    expect(planSteps([t("a"), t("b"), t("c")], 3, "2027-03-30", "2027-03-31", WEEK).days).toEqual(["2027-03-30", "2027-03-31", "2027-03-30"]);
  });
  it("starts on a Saturday with Monday, and stays on today when no workday is left", () => {
    expect(planSteps([t("a")], 1, "2027-01-09", "2027-03-31", WEEK).days).toEqual(["2027-01-11"]);
    expect(planSteps([t("a")], 1, "2027-01-30", "2027-01-31", WEEK).days).toEqual(["2027-01-30"]);
  });
});
