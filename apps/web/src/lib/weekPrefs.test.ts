import { describe, expect, it } from "vitest";
import { DEFAULT_PREFS, parsePrefs } from "./weekPrefs";

describe("parsePrefs", () => {
  it("falls back to the defaults for nothing, junk or the wrong shape", () => {
    expect(parsePrefs(null)).toEqual(DEFAULT_PREFS);
    expect(parsePrefs("{not json")).toEqual(DEFAULT_PREFS);
    expect(parsePrefs(JSON.stringify({ density: 4, weekend: "x", segment: "nope", collapsedDone: "a" }))).toEqual(DEFAULT_PREFS);
  });
  it("keeps valid values and drops bad day keys", () => {
    const p = parsePrefs(JSON.stringify({ density: "compact", hideDone: true, weekend: "fold", segment: "blocked", panelCollapsed: true, collapsedDone: ["2026-12-09", "x", 3] }));
    expect(p).toEqual({ density: "compact", hideDone: true, weekend: "fold", segment: "blocked", panelCollapsed: true, collapsedDone: ["2026-12-09"] });
  });
});
