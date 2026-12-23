import { describe, expect, it } from "vitest";
import { CATALOG, GADGET_IDS, TODAY_WIDGETS } from "./layoutCatalog";
import { NAV_GROUPS } from "./nav";
import { GADGETS } from "./gadgets";
import { SEGMENTS } from "./weekPrefs";
import {
  arrangeForCols,
  COLS,
  compact,
  DEFAULT_WEEK,
  hasOverlap,
  hideWidget,
  layoutFromLegacy,
  legacyIsCustomised,
  mergeDocs,
  normalizeLayout,
  type Layout,
  type LayoutsDoc,
  parseLayoutsDoc,
  type Placement,
  placeAt,
  showWidget,
  unknownIds,
  uniqueName,
  WEEK_SEGMENTS,
  drawn,
  upgradeLayout,
  EMPTY_DOC,
  wireDoc,
} from "./layoutModel";
import { BALANCED, STANDARD_LAYOUTS } from "./layoutStandard";

const spec = (id: string) => TODAY_WIDGETS.find((s) => s.id === id)!;
const visible = (l: Layout) => l.pages.today!.widgets.filter((w) => !w.hidden);

describe("the catalog matches the app", () => {
  it("lists every sidebar tab and gadget, and the Week segments", () => {
    expect(CATALOG.tabs).toEqual(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id)));
    expect([...GADGET_IDS].sort()).toEqual(Object.keys(GADGETS).sort());
    expect([...WEEK_SEGMENTS]).toEqual(SEGMENTS);
  });
});

describe("standard layouts", () => {
  it("are valid, without overlaps, and have every widget", () => {
    expect(STANDARD_LAYOUTS.map((l) => l.id)).toEqual(["balanced", "focus", "wide"]);
    for (const l of STANDARD_LAYOUTS) {
      expect(l.pages.today!.widgets.map((w) => w.id).sort()).toEqual(TODAY_WIDGETS.map((s) => s.id).sort());
      expect(hasOverlap(l.pages.today!.widgets)).toBe(false);
      expect(l.sidebar.hidden).not.toContain("today");
    }
  });
  it("every standard layout shows the Scratchpad, and an older own layout gets it too", () => {
    expect(CATALOG.tabs).toContain("scratch");
    for (const l of STANDARD_LAYOUTS) expect(l.sidebar.hidden).not.toContain("scratch");
    const old = normalizeLayout({ id: "old", sidebar: { order: ["board", "today"], hidden: ["people"] } })!;
    expect(old.sidebar.hidden).not.toContain("scratch");
  });
  it("Focus shows few tabs and no right panel; Wide keeps the panel", () => {
    const focus = STANDARD_LAYOUTS[1]!;
    expect(focus.rightPanel.mode).toBe("hidden");
    expect(CATALOG.tabs.length - focus.sidebar.hidden.length).toBeLessThanOrEqual(8);
    expect(STANDARD_LAYOUTS[2]!.rightPanel.mode).toBe("shown");
  });
});

describe("normalising a layout", () => {
  it("rejects what has no id, and falls back to defaults for missing parts", () => {
    expect(normalizeLayout(null)).toBeNull();
    expect(normalizeLayout({ name: "x" })).toBeNull();
    const l = normalizeLayout({ id: "a" })!;
    expect(l.name).toBe("Layout");
    expect(l.sidebar.mode).toBe("always");
    expect(l.rightPanel.widgets.map((g) => g.id)).toEqual([...GADGET_IDS]);
    expect(l.rightPanel.widgets.find((g) => g.id === "habits")!.hidden).toBe(true);
    expect(visible(l).length).toBe(TODAY_WIDGETS.length);
    expect(l.week).toEqual(DEFAULT_WEEK);
  });
  it("clamps sizes and keeps widgets inside the 12 columns", () => {
    const l = normalizeLayout({ id: "a", pages: { today: { widgets: [{ id: "board", x: 40, y: -3, w: 99, h: 0 }] } } })!;
    const b = l.pages.today!.widgets.find((w) => w.id === "board")!;
    expect(b.w).toBe(COLS);
    expect(b.x).toBe(0);
    expect(b.y).toBeGreaterThanOrEqual(0);
    expect(b.h).toBeGreaterThanOrEqual(spec("board").minH);
  });
  it("never lets Today or Settings be hidden", () => {
    const l = normalizeLayout({ id: "a", sidebar: { hidden: ["today", "settings", "week"] } })!;
    expect(l.sidebar.hidden).toEqual(["week"]);
  });
  it("keeps tabs, gadgets, widgets, pages and fields it does not know, and ignores them", () => {
    const l = normalizeLayout({
      id: "a",
      schema: 7,
      sidebar: { order: ["week", "teleport"], hidden: ["hologram"] },
      rightPanel: { widgets: [{ id: "weather", hidden: false }, { id: "clock", hidden: true }] },
      pages: { today: { widgets: [{ id: "crystal-ball", x: 0, y: 0, w: 3, h: 4 }] }, journal: { widgets: [{ id: "x", x: 0, y: 0, w: 3, h: 3 }] } },
      futureField: { a: 1 },
    })!;
    expect(l.schema).toBe(7);
    expect(l.sidebar.order).toContain("teleport");
    expect(l.sidebar.hidden).toContain("hologram");
    expect(l.rightPanel.widgets.map((g) => g.id)).toContain("weather");
    expect(l.pages.today!.widgets.some((w) => w.id === "crystal-ball")).toBe(true);
    expect(l.pages.journal!.widgets[0]!.id).toBe("x");
    expect(l.extra).toEqual({ futureField: { a: 1 } });
    expect(unknownIds(l).sort()).toEqual(["crystal-ball", "hologram", "teleport", "weather", "x"]);
    expect(drawn(l, "today").some((w) => w.id === "crystal-ball")).toBe(false);
    // a round trip keeps all of it
    expect(normalizeLayout(JSON.parse(JSON.stringify(l)))).toEqual(l);
  });
  it("adds widgets and gadgets that appeared later, in every layout", () => {
    const cat = { ...CATALOG, gadgets: [...CATALOG.gadgets, { id: "newgadget" }], pages: { today: [...TODAY_WIDGETS, { id: "scratch", title: "Scratch", hint: "", minW: 2, minH: 4, defW: 4, defH: 10, defFit: true }] } };
    for (const base of STANDARD_LAYOUTS) {
      const l = normalizeLayout(JSON.parse(JSON.stringify(base)), cat)!;
      const w = l.pages.today!.widgets.find((x) => x.id === "scratch")!;
      expect(w.hidden).toBe(false);
      expect(w.y).toBeGreaterThanOrEqual(0);
      expect(hasOverlap(l.pages.today!.widgets.filter((x) => cat.pages.today.some((s) => s.id === x.id)))).toBe(false);
      expect(l.rightPanel.widgets.find((g) => g.id === "newgadget")!.hidden).toBe(false);
    }
  });
  it("settles overlapping widgets", () => {
    const l = normalizeLayout({ id: "a", pages: { today: { widgets: [{ id: "hero", x: 0, y: 0, w: 12, h: 12 }, { id: "board", x: 0, y: 0, w: 12, h: 30 }] } } })!;
    expect(hasOverlap(visible(l))).toBe(false);
  });
  it("upgrades a document without a schema number", () => {
    const l = upgradeLayout({ ...BALANCED, schema: 0 });
    expect(l.schema).toBe(1);
  });
});

describe("the stored document", () => {
  it("is empty when nothing was saved", () => {
    expect(parseLayoutsDoc(undefined).problem).toBeNull();
    expect(parseLayoutsDoc({}).doc).toEqual(EMPTY_DOC);
  });
  it("falls back with a message when it cannot be read, and keeps unreadable entries", () => {
    expect(parseLayoutsDoc("junk").problem).toMatch(/could not be read/);
    expect(parseLayoutsDoc({ own: "x" }).problem).not.toBeNull();
    const p = parseLayoutsDoc({ own: [{ id: "a", name: "Mine" }, 5, { id: "balanced" }], defaultId: "a" });
    expect(p.doc.own.map((l) => l.id)).toEqual(["a"]);
    expect(p.doc.unreadable).toEqual([5, { id: "balanced" }]); // not lost
  });
});

describe("the grid", () => {
  const ws = (): Placement[] => BALANCED.pages.today!.widgets.map((w) => ({ ...w }));
  it("compacts upward without overlaps", () => {
    const messy = ws().map((w, i) => ({ ...w, y: w.y + i * 7 }));
    const c = compact(messy);
    expect(hasOverlap(c)).toBe(false);
    expect(c.find((w) => w.id === "hero")!.y).toBe(0);
  });
  it("moving a widget onto another pushes it down; nothing overlaps", () => {
    const moved = placeAt(ws(), "board", { x: 0, y: 0 }, spec("board"));
    expect(hasOverlap(moved)).toBe(false);
    expect(moved.find((w) => w.id === "board")!.y).toBe(0);
    expect(moved.find((w) => w.id === "hero")!.y).toBeGreaterThan(0);
  });
  it("resizing keeps the minimum and the 12 columns", () => {
    const r = placeAt(ws(), "tray", { w: 40, h: 1 }, spec("tray"));
    const t = r.find((w) => w.id === "tray")!;
    expect(t.w + t.x).toBeLessThanOrEqual(COLS);
    expect(t.h).toBeGreaterThanOrEqual(spec("tray").minH);
    expect(hasOverlap(r)).toBe(false);
  });
  it("hides and shows again without overlaps", () => {
    const h = hideWidget(ws(), "meetings");
    expect(h.find((w) => w.id === "meetings")!.hidden).toBe(true);
    expect(hasOverlap(h)).toBe(false);
    const s = showWidget(h, spec("meetings"));
    expect(s.find((w) => w.id === "meetings")!.hidden).toBe(false);
    expect(hasOverlap(s)).toBe(false);
  });
  it("random moves and resizes never leave an overlap", () => {
    let seed = 7;
    const rnd = (n: number) => {
      seed = (seed * 1664525 + 1013904223) % 4294967296;
      return Math.floor((seed / 4294967296) * n);
    };
    let cur = ws();
    for (let i = 0; i < 200; i++) {
      const w = cur[rnd(cur.length)]!;
      const s = spec(w.id);
      cur = rnd(2) ? placeAt(cur, w.id, { x: rnd(12), y: rnd(80) }, s) : placeAt(cur, w.id, { w: 1 + rnd(12), h: 1 + rnd(50) }, s);
      if (rnd(7) === 0) cur = hideWidget(cur, w.id);
      if (rnd(5) === 0) cur = showWidget(cur, s);
      expect(hasOverlap(cur)).toBe(false);
      for (const p of cur) expect(p.x + p.w).toBeLessThanOrEqual(COLS);
    }
  });
  it("derives a narrow arrangement from the wide one by reading order", () => {
    const wide = compact(ws());
    const order = [...wide].sort((a, b) => a.y - b.y || a.x - b.x).map((w) => w.id);
    const six = arrangeForCols(wide, 6);
    expect(hasOverlap(six)).toBe(false);
    for (const p of six) expect(p.x + p.w).toBeLessThanOrEqual(6);
    // tray and board were side by side and still are
    const tray = six.find((w) => w.id === "tray")!;
    const board = six.find((w) => w.id === "board")!;
    expect(tray.y).toBe(board.y);
    expect([...six].sort((a, b) => a.y - b.y || a.x - b.x).map((w) => w.id)).toEqual(order);
    const one = arrangeForCols(wide, 1);
    expect(one.every((w) => w.x === 0 && w.w === 1)).toBe(true);
    expect(hasOverlap(one)).toBe(false);
    expect([...one].sort((a, b) => a.y - b.y).map((w) => w.id)).toEqual(order);
  });
  it("a fitted widget with nothing in it takes no room", () => {
    const hOf = (p: Placement) => (p.id === "meetings" ? 0 : p.h);
    const c = compact(ws(), hOf);
    expect(c.find((w) => w.id === "timeline")!.y).toBe(c.find((w) => w.id === "hero")!.h);
  });
});

describe("carrying the old preferences over", () => {
  const plain = { nav: { order: [], hidden: [] }, gadgets: { order: [], hidden: ["habits"], collapsed: {} }, sidebarMode: "always" as const, dockMode: "shown" as const, week: {} };
  it("sees nothing customised in the defaults", () => {
    expect(legacyIsCustomised(plain)).toBe(false);
    expect(legacyIsCustomised({ ...plain, gadgets: { order: [...GADGET_IDS], hidden: ["habits"], collapsed: {} } })).toBe(false);
  });
  it("sees each kind of customisation", () => {
    expect(legacyIsCustomised({ ...plain, nav: { order: ["week"], hidden: [] } })).toBe(true);
    expect(legacyIsCustomised({ ...plain, nav: { order: [], hidden: ["people"] } })).toBe(true);
    expect(legacyIsCustomised({ ...plain, sidebarMode: "icons" })).toBe(true);
    expect(legacyIsCustomised({ ...plain, dockMode: "hidden" })).toBe(true);
    expect(legacyIsCustomised({ ...plain, gadgets: { order: [], hidden: [], collapsed: {} } })).toBe(true);
    expect(legacyIsCustomised({ ...plain, gadgets: { order: [], hidden: ["habits"], collapsed: { week: false } } })).toBe(true);
    expect(legacyIsCustomised({ ...plain, week: { trayRem: 14 } })).toBe(true);
    expect(legacyIsCustomised({ ...plain, week: { dayWeights: [2, 1, 1, 1, 1, 1, 1] } })).toBe(true);
  });
  it("becomes a layout that says the same", () => {
    const l = layoutFromLegacy(
      { nav: { order: ["week", "today"], hidden: ["people", "today"] }, gadgets: { order: ["focus", "clock"], hidden: ["clock"], collapsed: { notes: false } }, sidebarMode: "icons", dockMode: "hover", week: { trayRem: 14, segmentsOff: ["done"] } },
      BALANCED,
      "My layout",
      "mine",
      "2026-12-22T00:00:00Z",
    );
    expect(l.name).toBe("My layout");
    expect(l.sidebar).toEqual({ mode: "icons", order: ["week", "today"], hidden: ["people"] });
    expect(l.rightPanel.mode).toBe("hover");
    expect(l.rightPanel.widgets.slice(0, 2)).toEqual([{ id: "focus", hidden: false }, { id: "clock", hidden: true }]);
    expect(l.rightPanel.widgets.find((g) => g.id === "habits")!.hidden).toBe(true); // a gadget the old list never mentioned
    expect(l.rightPanel.collapsed).toEqual({ notes: false });
    expect(l.week.trayRem).toBe(14);
    expect(l.week.segmentsOff).toEqual(["done"]);
    expect(l.pages.today).toEqual(BALANCED.pages.today); // the Today look is unchanged
    expect(normalizeLayout(l)).toEqual(l);
  });
});

describe("two windows", () => {
  const mk = (id: string, name: string, rev = 1): Layout => ({ ...BALANCED, id, name, rev });
  const doc = (...own: Layout[]): LayoutsDoc => ({ schema: 1, own, defaultId: "balanced" });
  it("takes the side that changed", () => {
    const a = mk("a", "A");
    const edited = { ...a, name: "A2", rev: 2 };
    expect(mergeDocs(doc(a), doc(edited), doc(a)).doc.own[0]!.name).toBe("A2");
    expect(mergeDocs(doc(a), doc(a), doc(edited)).doc.own[0]!.name).toBe("A2");
  });
  it("keeps both when both changed the same layout", () => {
    const a = mk("a", "A");
    const m = mergeDocs(doc(a), doc({ ...a, name: "Mine", rev: 2 }), doc({ ...a, name: "Theirs", rev: 2 }));
    expect(m.conflicts).toEqual(["Mine"]);
    expect(m.doc.own.map((l) => l.name).sort()).toEqual(["Mine", "Theirs (other window)"]);
  });
  it("keeps layouts added in either window, and a layout changed where the other deleted it", () => {
    const a = mk("a", "A");
    const b = mk("b", "B");
    const c = mk("c", "C");
    const m = mergeDocs(doc(a), doc(a, b), doc(a, c));
    expect(m.doc.own.map((l) => l.id).sort()).toEqual(["a", "b", "c"]);
    const kept = mergeDocs(doc(a), doc(), doc({ ...a, rev: 2, name: "Edited" }));
    expect(kept.doc.own.map((l) => l.name)).toEqual(["Edited"]);
  });
  it("tells two layouts of the same name apart", () => {
    const m = mergeDocs(doc(), doc(mk("x", "My layout")), doc(mk("y", "My layout")));
    expect(new Set(m.doc.own.map((l) => l.name)).size).toBe(2);
  });
  it("makes names unique", () => {
    expect(uniqueName("Focus", ["Focus", "Focus (2)"])).toBe("Focus (3)");
    expect(uniqueName("  ", [])).toBe("Layout");
  });
});

describe("shortcuts and pages of layouts", () => {
  const doc = (quick?: LayoutsDoc["quick"]): LayoutsDoc => ({ ...EMPTY_DOC, ...(quick ? { quick } : {}) });

  it("a document from before them reads as it did, and one with them is stored and read back whole", () => {
    expect(parseLayoutsDoc({ schema: 1, own: [], defaultId: "focus" }).doc.quick).toBeUndefined();
    expect(wireDoc(doc())).not.toHaveProperty("quick");
    const read = parseLayoutsDoc({ schema: 1, own: [], defaultId: "balanced", quick: { focus: { key: "", page: "boards", later: 1 }, bad: "x", wide: { key: 7 } } }).doc;
    expect(read.quick).toEqual({ focus: { key: "", page: "boards", later: 1 }, wide: {} });
    expect(parseLayoutsDoc(wireDoc(read)).doc.quick).toEqual(read.quick);
  });

  it("takes them back from an older app's cache, which kept them as unknown fields", () => {
    const read = parseLayoutsDoc({ schema: 1, own: [], defaultId: "balanced", extra: { quick: { focus: { key: "Alt+Shift+Digit7" } } } }).doc;
    expect(read.quick).toEqual({ focus: { key: "Alt+Shift+Digit7" } });
    expect(read.extra).toBeUndefined();
  });

  it("merges field by field, and a server without them removes nothing", () => {
    const base = doc({ focus: { key: "Alt+Shift+Digit7", page: "boards" } });
    const local = doc({ focus: { key: "", page: "boards" }, wide: { page: "week" } });
    const server = doc({ focus: { key: "Alt+Shift+Digit7", page: "notes" }, balanced: { key: "Alt+Shift+KeyW" } });
    expect(mergeDocs(base, local, server).doc.quick).toEqual({ focus: { key: "", page: "notes" }, wide: { page: "week" }, balanced: { key: "Alt+Shift+KeyW" } });
    expect(mergeDocs(base, base, doc()).doc.quick).toEqual(base.quick); // an older backup
  });
});
