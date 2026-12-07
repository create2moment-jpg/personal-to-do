import { afterEach, describe, expect, it, vi } from "vitest";
import { watchDay } from "./dayClock";

const fakeTarget = () => {
  const fns: Record<string, Array<() => void>> = {};
  return {
    addEventListener: (t: string, f: () => void) => void (fns[t] = [...(fns[t] ?? []), f]),
    removeEventListener: (t: string, f: () => void) => void (fns[t] = (fns[t] ?? []).filter((x) => x !== f)),
    fire: (t: string) => (fns[t] ?? []).forEach((f) => f()),
    count: () => Object.values(fns).reduce((n, a) => n + a.length, 0),
  };
};

afterEach(() => vi.useRealTimers());

describe("watchDay", () => {
  it("fires at the day change from the timer, once", () => {
    vi.useFakeTimers();
    let today = "2026-12-14";
    const seen: string[][] = [];
    const stop = watchDay((d, p) => seen.push([d, p]), { now: () => today, doc: fakeTarget(), win: fakeTarget() });
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual([]);
    today = "2026-12-15";
    vi.advanceTimersByTime(30_000);
    vi.advanceTimersByTime(60_000);
    expect(seen).toEqual([["2026-12-15", "2026-12-14"]]);
    stop();
  });

  it("catches up when a sleeping tab becomes visible or gets focus, and cleans up", () => {
    vi.useFakeTimers();
    let today = "2026-12-14";
    const doc = fakeTarget();
    const win = fakeTarget();
    const seen: string[] = [];
    const stop = watchDay((d) => seen.push(d), { now: () => today, doc, win });
    today = "2026-12-15";
    doc.fire("visibilitychange");
    today = "2026-12-16";
    win.fire("focus");
    expect(seen).toEqual(["2026-12-15", "2026-12-16"]);
    stop();
    expect(doc.count() + win.count()).toBe(0);
    today = "2026-12-17";
    vi.advanceTimersByTime(120_000);
    expect(seen).toHaveLength(2);
  });
});
