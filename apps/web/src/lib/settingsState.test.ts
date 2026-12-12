import { describe, expect, it } from "vitest";
import { DEFAULT_MISC } from "./miscPrefs";
import { DEFAULT_NAV_PREFS } from "./navPrefs";
import { changedIds, ROW_STATE, SERVER_DEFAULTS, type Snapshot } from "./settingsState";
import { ROWS } from "./settingsRegistry";
import { DEFAULTS } from "./theme";
import { DEFAULT_PREFS } from "./weekPrefs";

const base = (): Snapshot => ({
  appearance: DEFAULTS,
  zoom: 100,
  nav: DEFAULT_NAV_PREFS,
  week: DEFAULT_PREFS,
  focus: false,
  pinned: false,
  misc: DEFAULT_MISC,
  server: { timezone: "UTC", work_minutes: 540, ...SERVER_DEFAULTS },
});
const ORDER = ROWS.map((r) => r.id);

describe("changed settings", () => {
  it("nothing differs at the defaults", () => {
    expect(changedIds(base(), ORDER)).toEqual([]);
  });
  it("every tracked row exists in the registry", () => {
    for (const id of Object.keys(ROW_STATE)) expect(ORDER).toContain(id);
  });
  it("lists what differs, in registry order", () => {
    const s = { ...base(), appearance: { ...DEFAULTS, radius: "round" as const, accent: "teal" as const }, week: { ...DEFAULT_PREFS, layout: "cards" as const }, misc: { ...DEFAULT_MISC, minimap: false } };
    expect(changedIds(s, ORDER)).toEqual(["accent", "radius", "week-layout", "board-minimap"]);
  });
  it("a reset puts exactly that row back and leaves the others", () => {
    const s = { ...base(), appearance: { ...DEFAULTS, radius: "round" as const, font: "serif" as const }, zoom: 125 };
    const after = ROW_STATE.radius!.reset(s);
    expect(after.appearance.radius).toBe(DEFAULTS.radius);
    expect(after.appearance.font).toBe("serif");
    expect(after.zoom).toBe(125);
    expect(ROW_STATE.zoom!.reset(s).zoom).toBe(100);
  });
  it("tracks the Lanes preferences and the server's workspace settings", () => {
    const s = { ...base(), week: { ...DEFAULT_PREFS, laneRows: { active: 2, planned: 1, done: 1 }, trayRem: 12 }, server: { ...base().server!, buffer_percent: 20 } };
    expect(changedIds(s, ORDER)).toEqual(expect.arrayContaining(["week-rows", "week-tray", "work-buffer"]));
    expect(ROW_STATE["work-buffer"]!.reset(s).server!.buffer_percent).toBe(10);
  });
  it("names the value and the default in words", () => {
    const s = { ...base(), misc: { ...DEFAULT_MISC, gettingStarted: false } };
    expect(ROW_STATE["today-getting-started"]!.value(s)).toBe("Dismissed");
    expect(ROW_STATE["today-getting-started"]!.def).toBe("May show");
  });
});
