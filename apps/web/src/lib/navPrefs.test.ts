import { describe, expect, it } from "vitest";
import { NAV_GROUPS } from "./nav";
import { moveNavItem, resolveNav, sanitizeNavPrefs, toggleNavHidden } from "./navPrefs";

const ids = (g: ReturnType<typeof resolveNav>[number]) => g.items.map((i) => i.id);

describe("nav prefs", () => {
  it("defaults to the built-in order", () => {
    const r = resolveNav({ order: [], hidden: [] });
    expect(r.map((g) => g.label)).toEqual(NAV_GROUPS.map((g) => g.label));
    expect(ids(r[0]!)).toEqual(NAV_GROUPS[0]!.items.map((i) => i.id));
  });
  it("moves an item up and down inside its group only", () => {
    const up = moveNavItem({ order: [], hidden: [] }, "week", -1);
    expect(ids(resolveNav(up)[0]!).slice(0, 3)).toEqual(["today", "week", "board"]);
    const down = moveNavItem(up, "week", 1);
    expect(ids(resolveNav(down)[0]!).slice(0, 3)).toEqual(["today", "board", "week"]);
    // other groups are untouched
    expect(ids(resolveNav(up)[1]!)).toEqual(NAV_GROUPS[1]!.items.map((i) => i.id));
  });
  it("cannot move past the ends", () => {
    const p = { order: [], hidden: [] };
    expect(moveNavItem(p, "today", -1)).toBe(p);
    const last = NAV_GROUPS[0]!.items.at(-1)!.id;
    expect(moveNavItem(p, last, 1)).toBe(p);
  });
  it("hides and shows items, and drops a group left empty", () => {
    let p = toggleNavHidden({ order: [], hidden: [] }, "week");
    expect(ids(resolveNav(p)[0]!)).not.toContain("week");
    expect(ids(resolveNav(p, true)[0]!)).toContain("week");
    p = toggleNavHidden(p, "week");
    expect(ids(resolveNav(p)[0]!)).toContain("week");
    const all = { order: [], hidden: NAV_GROUPS[2]!.items.map((i) => i.id as string) };
    expect(resolveNav(all).map((g) => g.label)).toEqual(["Plan", "Think"]);
  });
  it("sanitises stored or imported values", () => {
    expect(sanitizeNavPrefs({ order: ["week", "nope", 3, "week", "settings"], hidden: ["today", {}] })).toEqual({ order: ["week"], hidden: ["today"] });
    expect(sanitizeNavPrefs("x")).toEqual({ order: [], hidden: [] });
  });
  it("new items that are not in a stored order go last in their group", () => {
    const r = resolveNav({ order: ["week"], hidden: [] });
    expect(ids(r[0]!)[0]).toBe("week");
    expect(ids(r[0]!)).toHaveLength(NAV_GROUPS[0]!.items.length);
  });
});
