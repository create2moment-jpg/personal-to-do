import { describe, expect, it } from "vitest";
import { DEFAULT_ROADMAP_PREFS, parseRoadmapPrefs } from "./roadmapPrefs";

describe("roadmap preferences", () => {
  it("falls back to the defaults for nothing or garbage", () => {
    expect(parseRoadmapPrefs(null)).toEqual(DEFAULT_ROADMAP_PREFS);
    expect(parseRoadmapPrefs("{nope")).toEqual(DEFAULT_ROADMAP_PREFS);
    expect(parseRoadmapPrefs("[]").level).toBe(2);
  });
  it("keeps what is well-formed and drops the rest", () => {
    const p = parseRoadmapPrefs(
      JSON.stringify({ level: 3, toggled: { a1: true, "bad key!": true, b: "yes" }, hiddenCols: ["project", "nope"], widths: { dates: 99, status: 10, junk: 5 }, kinds: ["epic", "saga"], hideDone: true, project: "p-1", loose: true }),
    );
    expect(p.level).toBe(3);
    expect(p.toggled).toEqual({ a1: true });
    expect(p.hiddenCols).toEqual(["project"]);
    expect(p.widths).toEqual({ dates: 40, status: 10 }); // clamped
    expect(p.kinds).toEqual(["epic"]);
    expect(p.hideDone).toBe(true);
    expect(p.loose).toBe(true);
  });
  it("never ends up with no level at all", () => {
    expect(parseRoadmapPrefs(JSON.stringify({ kinds: [] })).kinds).toHaveLength(4);
    expect(parseRoadmapPrefs(JSON.stringify({ level: 4 })).level).toBe(2);
  });
});
