import { describe, expect, it } from "vitest";
import type { RenewalOut } from "./api.gen";
import { dueNow, everyLabel, leftLabel, renewalNews } from "./renewals";

const item = (days_left: number, extra: Partial<RenewalOut> = {}): RenewalOut => ({
  id: "a", name: "Cloud", kind: "subscription", due_on: "2027-01-20", month_day: 20, every_months: 12, remind_days: 14, cost: "20 EUR", note: "", renewed_on: null, days_left,
  state: days_left < 0 ? "over" : days_left <= 14 ? "soon" : "later", ...extra,
});

describe("renewals", () => {
  it("says each step once, also after days without the app", () => {
    expect(renewalNews([item(15)], [])).toBeNull();
    const first = renewalNews([item(12)], [])!;
    expect(first.title).toBe("Cloud runs out in 12 days");
    expect(first.body).toBe("Subscription · 20 EUR");
    expect(renewalNews([item(9)], first.said)).toBeNull();
    const week = renewalNews([item(5)], first.said)!;
    expect(week.title).toBe("Cloud runs out in 5 days");
    const over = renewalNews([item(-2)], week.said)!;
    expect(over.title).toBe("Cloud ran out 2 days ago");
    expect(renewalNews([item(-9)], over.said)).toBeNull();
  });

  it("starts again once it was renewed", () => {
    const said = renewalNews([item(0)], [])!.said;
    expect(renewalNews([item(0, { due_on: "2028-01-20" })], said)?.title).toBe("Cloud runs out today");
  });

  it("does not say a step again when Undo brings it back", () => {
    const a = renewalNews([item(5)], [])!.said;
    const b = renewalNews([item(1, { id: "b" })], a)!.said; // the first one was removed meanwhile
    expect(renewalNews([item(5), item(1, { id: "b" })], b)).toBeNull();
  });

  it("puts several into one message", () => {
    const news = renewalNews([item(1), item(3, { id: "b", name: "Passport" })], [])!;
    expect(news.title).toBe("2 renewals need a look");
    expect(news.body).toBe("Cloud runs out tomorrow, Passport runs out in 3 days");
  });

  it("words and what is due", () => {
    expect([leftLabel(0), leftLabel(1), leftLabel(-1), leftLabel(-4)]).toEqual(["today", "tomorrow", "yesterday", "4 days ago"]);
    expect([everyLabel(12), everyLabel(5)]).toEqual(["Every year", "Every 5 months"]);
    expect(dueNow([item(20), item(2), item(-1)])).toHaveLength(2);
  });
});
