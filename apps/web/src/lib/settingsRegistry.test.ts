import { describe, expect, it } from "vitest";
import { SHORTCUTS, shortcutRowId } from "./shortcuts";
import { CATEGORIES, GROUPS, groupHits, resolveSection, ROWS, searchRows } from "./settingsRegistry";

describe("settings search", () => {
  it("finds a row by its label, help text or keywords, any word order", () => {
    expect(searchRows("accent")[0]!.row.id).toBe("accent");
    expect(searchRows("hover sidebar").map((h) => h.row.id)).toContain("sidebar-mode");
    expect(searchRows("blur").map((h) => h.row.id)).toContain("translucent");
    expect(searchRows("4k").map((h) => h.row.id)).toContain("display");
    expect(searchRows("ZOOM").map((h) => h.row.id)).toContain("zoom");
  });
  it("needs every word to match, and ignores case and accents", () => {
    expect(searchRows("sidebar banana")).toEqual([]);
    expect(searchRows("  ")).toEqual([]);
    expect(searchRows("TRANSLUCÉNCY").length).toBeGreaterThan(0);
  });
  it("ranks label matches above help matches", () => {
    const ids = searchRows("font").map((h) => h.row.id);
    expect(ids[0]).toBe("font");
    expect(ids.indexOf("font")).toBeLessThan(ids.indexOf("font-size") === -1 ? 99 : ids.indexOf("font-size") + 1);
  });
  it("groups hits by category in list order", () => {
    const g = groupHits(searchRows("sidebar"));
    const order = g.map((x) => CATEGORIES.findIndex((c) => c.id === x.category.id));
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(g.every((x) => x.hits.every((h) => h.row.cat === x.category.id))).toBe(true);
  });
  it("every row belongs to a category and ids are unique", () => {
    expect(ROWS.every((r) => CATEGORIES.some((c) => c.id === r.cat))).toBe(true);
    expect(new Set(ROWS.map((r) => r.id)).size).toBe(ROWS.length);
  });
});

describe("settings addresses", () => {
  it("keeps the old section names working", () => {
    expect(resolveSection("gadgets")).toEqual({ cat: "gadgets" });
    expect(resolveSection("lock")).toEqual({ cat: "privacy", row: "lock" });
    expect(resolveSection("reminders")).toEqual({ cat: "notifications", row: "reminders" });
  });
  it("makes each category linkable, and a row id too; unknown gives nothing", () => {
    for (const c of CATEGORIES) expect(resolveSection(c.id)).toEqual({ cat: c.id });
    expect(resolveSection("translucent")).toEqual({ cat: "appearance", row: "translucent" });
    expect(resolveSection("nope")).toBeNull();
    expect(resolveSection(undefined)).toBeNull();
  });
});

describe("shortcut rows", () => {
  it("each shortcut has a unique slug id that is registered for search", () => {
    const ids = SHORTCUTS.map(([label]) => shortcutRowId(label));
    expect(new Set(ids).size).toBe(ids.length);
    expect(ids.every((i) => /^kbd-[a-z0-9-]+$/.test(i))).toBe(true);
    for (const id of ids) expect(ROWS.some((r) => r.id === id && r.cat === "keyboard")).toBe(true);
    expect(searchRows("pin unpin").some((h) => h.row.id === shortcutRowId("Sidebar: pin / unpin (Show on hover) or collapse to icons"))).toBe(true);
  });
});

describe("settings sections", () => {
  it("every category sits in one of the small headings and has a blurb", () => {
    for (const c of CATEGORIES) {
      expect(GROUPS).toContain(c.group);
      expect(c.blurb.length).toBeGreaterThan(10);
    }
    expect(GROUPS.every((g) => CATEGORIES.some((c) => c.group === g))).toBe(true);
  });
  it("has separate pages for Today, Week view, Tasks, Notes and Boards, and Changed is linkable", () => {
    for (const id of ["today", "week", "tasks", "notes", "boards"]) expect(resolveSection(id)).toEqual({ cat: id });
    expect(resolveSection("changed")).toEqual({ cat: "changed" });
    expect(resolveSection("lanes")).toEqual({ cat: "week", row: "week-layout" });
    expect(resolveSection("board-minimap")).toEqual({ cat: "boards", row: "board-minimap" });
  });
  it("finds the new rows by search", () => {
    expect(searchRows("minimap")[0]!.row.id).toBe("board-minimap");
    expect(searchRows("quick add priority").map((h) => h.row.id)).toContain("tasks-quick-add");
    expect(searchRows("lanes divider").map((h) => h.row.id)).toContain("week-rows");
  });
});
