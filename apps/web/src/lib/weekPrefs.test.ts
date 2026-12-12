import { describe, expect, it, vi } from "vitest";
import { DEFAULT_PREFS, parsePrefs } from "./weekPrefs";

describe("parsePrefs", () => {
  it("falls back to the defaults for nothing, junk or the wrong shape", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(JSON.stringify({ density: 4, weekend: "x", segment: "nope", collapsedDone: "a" }))).toEqual(DEFAULT_PREFS);
  });
  it("keeps valid values and drops bad day keys", () => {
    const p = parsePrefs(JSON.stringify({ density: "compact", hideDone: true, weekend: "fold", segment: "blocked", panelCollapsed: true, collapsedDone: ["2026-12-09", "x", 3] }));
    expect(p).toEqual({ ...DEFAULT_PREFS, density: "compact", hideDone: true, weekend: "fold", segment: "blocked", panelCollapsed: true, collapsedDone: ["2026-12-09"] });
  });
  it("defaults to the Lanes layout and sanitises its fields", () => {
    expect(DEFAULT_PREFS.layout).toBe("lanes");
    expect(parsePrefs(JSON.stringify({ layout: "cards" })).layout).toBe("cards");
    expect(parsePrefs(JSON.stringify({ layout: "grid" })).layout).toBe("lanes");
    const p = parsePrefs(JSON.stringify({ laneRows: { active: 2, planned: -1, done: "x" }, doneRowFolded: true, trayOpen: false, trayRem: 99 }));
    expect(p.laneRows).toEqual({ active: 2, planned: DEFAULT_PREFS.laneRows.planned, done: DEFAULT_PREFS.laneRows.done });
    expect(p.doneRowFolded).toBe(true);
    expect(p.trayOpen).toBe(false);
    expect(p.trayRem).toBe(40);
    expect(parsePrefs(JSON.stringify({ trayRem: "tall" })).trayRem).toBe(DEFAULT_PREFS.trayRem);
  });
});

describe("week prefs store", () => {
  it("writes to storage synchronously (not inside a React updater) and merges patches", async () => {
    const mem = new Map<string, string>();
    vi.stubGlobal("localStorage", { getItem: (k: string) => mem.get(k) ?? null, setItem: (k: string, v: string) => void mem.set(k, v), removeItem: (k: string) => void mem.delete(k) });
    const { updateWeekPrefs } = await import("./weekPrefs");
    updateWeekPrefs({ density: "compact" });
    expect(JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!).density).toBe("compact");
    updateWeekPrefs({ weekend: "hide" });
    expect(JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!)).toMatchObject({ density: "compact", weekend: "hide" });
    updateWeekPrefs({ density: "comfortable", weekend: "auto" });
    expect(JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!)).toMatchObject({ density: "comfortable", weekend: "auto" });
    vi.unstubAllGlobals();
  });
});
