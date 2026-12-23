// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const server: { layouts: unknown } = { layouts: {} };
const patches: unknown[] = [];
vi.mock("./api", () => ({
  api: {
    settings: vi.fn(async () => ({ layouts: server.layouts })),
    updateSettings: vi.fn(async (c: { layouts: unknown }) => {
      patches.push(c.layouts);
      server.layouts = JSON.parse(JSON.stringify(c.layouts));
      return { layouts: server.layouts };
    }),
  },
}));
vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn() }) }));

import { loadAppearance, setAppearance } from "./theme";
import { loadGadgetPrefs, saveGadgetPrefsForTest } from "./gadgetsTestHook";
import { loadNavPrefs, setNavPrefs } from "./navPrefs";
import { loadWeekPrefs, updateWeekPrefs } from "./weekPrefs";
import * as S from "./layoutStore";

const reset = (legacy: Record<string, unknown> = {}) => {
  localStorage.clear();
  for (const [k, v] of Object.entries(legacy)) localStorage.setItem(k, JSON.stringify(v));
  server.layouts = {};
  patches.length = 0;
  S.__resetLayoutStore();
};

beforeEach(() => {
  (window as unknown as { matchMedia: unknown }).matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
  reset();
});

describe("first run after the update", () => {
  it("makes Balanced active when nothing was customised", () => {
    expect(S.getLayoutStore().activeId).toBe("balanced");
    expect(S.getLayoutStore().doc.own).toEqual([]);
  });
  it("turns the old preferences into My layout, active, and leaves the old keys alone", () => {
    const nav = { order: ["week", "today"], hidden: ["people"] };
    const week = { density: "compact", trayRem: 14, segmentsOff: ["done"] };
    reset({ "ppos.nav.v1": nav, "ppos.week.prefs.v1": week, "ppos.appearance": { sidebar: "icons", dock: "hidden", theme: "dark" }, "ppos.gadgets.v1": { order: ["focus", "clock"], hidden: ["clock"], collapsed: { week: false } } });
    const st = S.getLayoutStore();
    expect(st.active.name).toBe("My layout");
    expect(st.doc.own).toHaveLength(1);
    expect(st.activeId).toBe(st.doc.own[0]!.id);
    expect(loadNavPrefs()).toEqual({ order: ["week", "today"], hidden: ["people"] });
    expect(loadWeekPrefs()).toMatchObject({ density: "compact", trayRem: 14, segmentsOff: ["done"] });
    expect(loadAppearance()).toMatchObject({ sidebar: "icons", dock: "hidden", theme: "dark" });
    expect(loadGadgetPrefs().order.slice(0, 2)).toEqual(["focus", "clock"]);
    expect(JSON.parse(localStorage.getItem("ppos.nav.v1")!)).toEqual(nav); // nothing deleted
    expect(JSON.parse(localStorage.getItem("ppos.week.prefs.v1")!)).toEqual(week);
  });
  it("happens once: a second start finds the layout in the cache", () => {
    reset({ "ppos.nav.v1": { order: [], hidden: ["people"] } });
    const id = S.getLayoutStore().activeId;
    localStorage.setItem("ppos.nav.v1", JSON.stringify({ order: [], hidden: [] })); // changed behind its back: ignored
    S.__resetLayoutStore();
    expect(S.getLayoutStore().activeId).toBe(id);
    expect(loadNavPrefs().hidden).toEqual(["people"]);
  });
});

describe("one source of truth", () => {
  it("the old controls write to the active layout, not to their old keys", () => {
    reset({ "ppos.nav.v1": { order: [], hidden: ["people"] } });
    setNavPrefs({ order: ["week"], hidden: ["people", "roadmap"] });
    updateWeekPrefs({ trayRem: 20, density: "compact" });
    setAppearance({ ...loadAppearance(), sidebar: "hover" });
    saveGadgetPrefsForTest({ order: ["clock", "agenda"], hidden: ["agenda"], collapsed: {} });
    const l = S.getActiveLayout();
    expect(l.sidebar.hidden).toEqual(["people", "roadmap"]);
    expect(l.sidebar.order).toEqual(["week"]);
    expect(l.week.trayRem).toBe(20);
    expect(l.sidebar.mode).toBe("hover");
    expect(loadWeekPrefs().density).toBe("compact"); // not a layout field: still its own key
    expect(JSON.parse(localStorage.getItem("ppos.nav.v1")!).hidden).toEqual(["people"]);
    expect(JSON.parse(localStorage.getItem("ppos.appearance")!).sidebar).toBe("always"); // the old key keeps its last value
  });
  it("changing a standard layout makes an own copy and leaves the standard one alone", () => {
    expect(S.getLayoutStore().activeId).toBe("balanced");
    setNavPrefs({ order: [], hidden: ["people"] });
    const st = S.getLayoutStore();
    expect(st.active.name).toBe("Balanced (mine)");
    expect(st.activeId).not.toBe("balanced");
    expect(st.doc.own).toHaveLength(1);
    expect(S.allLayouts(st.doc)[0]!.sidebar.hidden).toEqual([]); // Balanced itself
    setNavPrefs({ order: [], hidden: ["people", "sprint"] });
    expect(S.getLayoutStore().doc.own).toHaveLength(1); // the same copy from now on
    expect(S.getLayoutStore().active.rev).toBeGreaterThan(1);
  });
  it("another layout can be chosen per device and survives a reload", () => {
    const id = S.duplicateLayout("focus")!;
    S.activate(id);
    S.__resetLayoutStore();
    expect(S.getLayoutStore().activeId).toBe(id);
    S.setSizeRule("medium", "wide");
    S.__resetLayoutStore();
    expect(S.getLayoutStore().sizes.medium).toBe("wide");
  });
});

describe("edit mode", () => {
  it("stores nothing until Save, restores after a reload, and can be cancelled", async () => {
    S.activate(S.duplicateLayout("balanced")!);
    const before = S.getActiveLayout();
    S.startEdit();
    setNavPrefs({ order: [], hidden: ["people"] });
    expect(S.getEffectiveLayout().sidebar.hidden).toEqual(["people"]);
    expect(S.getActiveLayout()).toEqual(before); // the saved layout is untouched
    S.__resetLayoutStore(); // a reload
    expect(S.isEditing()).toBe(true);
    expect(S.getEffectiveLayout().sidebar.hidden).toEqual(["people"]);
    S.cancelEdit();
    expect(S.isEditing()).toBe(false);
    expect(S.getEffectiveLayout().sidebar.hidden).toEqual([]);
    expect(localStorage.getItem("ppos.layout.draft.v1")).toBeNull();
  });
  it("undo and redo walk through the edits; reset goes back to the start", () => {
    S.startEdit();
    S.editDraft((l) => ({ ...l, name: "A" }));
    S.editDraft((l) => ({ ...l, name: "B" }));
    S.undoDraft();
    expect(S.getEffectiveLayout().name).toBe("A");
    S.redoDraft();
    expect(S.getEffectiveLayout().name).toBe("B");
    S.resetDraft();
    expect(S.getEffectiveLayout().name).toBe("Balanced");
    S.undoDraft();
    expect(S.getEffectiveLayout().name).toBe("B");
    S.cancelEdit();
  });
  it("saving a standard layout makes an own copy; saving an own one updates it; save as new keeps the original", async () => {
    S.startEdit();
    S.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: ["people"] } }));
    const r = await S.saveDraft();
    expect(r.ok).toBe(true);
    expect(S.getActiveLayout().name).toBe("Balanced (mine)");
    const id = S.getActiveLayout().id;
    S.startEdit();
    S.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: ["people", "sprint"] } }));
    await S.saveDraft();
    expect(S.getActiveLayout().id).toBe(id);
    expect(S.getActiveLayout().sidebar.hidden).toEqual(["people", "sprint"]);
    S.startEdit();
    S.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: [] } }));
    const r2 = await S.saveDraft({ asNew: "Clean" });
    expect(r2.ok && r2.id !== id).toBe(true);
    expect(S.getLayoutStore().doc.own.find((l) => l.id === id)!.sidebar.hidden).toEqual(["people", "sprint"]);
    expect(S.getActiveLayout().name).toBe("Clean");
  });
});

describe("the server", () => {
  it("pushes what changed and adopts what other windows saved", async () => {
    setNavPrefs({ order: [], hidden: ["people"] });
    await S.sync();
    expect(patches).toHaveLength(1);
    const pushed = server.layouts as { own: { name: string }[] };
    expect(pushed.own[0]!.name).toBe("Balanced (mine)");
    // another window saves a layout of its own
    const other = { ...(pushed.own[0] as object), id: "other1", name: "Elsewhere" };
    server.layouts = { ...pushed, own: [...pushed.own, other] };
    await S.sync();
    expect(S.getLayoutStore().doc.own.map((l) => l.name)).toContain("Elsewhere");
    expect(S.getLayoutStore().sync).toBe("idle");
  });
  it("keeps both versions when two windows changed the same layout", async () => {
    setNavPrefs({ order: [], hidden: ["people"] });
    await S.sync();
    const mine = S.getActiveLayout();
    const theirs = { ...mine, name: "Renamed there", rev: mine.rev + 1 };
    server.layouts = { ...(server.layouts as object), own: [theirs] };
    setNavPrefs({ order: [], hidden: ["people", "sprint"] }); // and here
    await S.sync();
    const names = S.getLayoutStore().doc.own.map((l) => l.name).sort();
    expect(names).toHaveLength(2);
    expect(names.some((n) => n.includes("(other window)"))).toBe(true);
  });
  it("never writes over a document it cannot read", async () => {
    server.layouts = "garbage";
    await S.sync();
    expect(S.getLayoutStore().problem).toMatch(/could not be read/);
    expect(S.getLayoutStore().activeId).toBe("balanced");
    setNavPrefs({ order: [], hidden: ["people"] });
    await S.sync();
    expect(patches).toHaveLength(0);
    expect(server.layouts).toBe("garbage");
  });
  it("offline: the work stays here and is marked", async () => {
    const api = (await import("./api")).api;
    vi.mocked(api.settings).mockRejectedValueOnce(new Error("offline"));
    setNavPrefs({ order: [], hidden: ["people"] });
    await S.sync();
    expect(S.getLayoutStore().sync).toBe("offline");
    expect(JSON.parse(localStorage.getItem("ppos.layouts.v1")!).doc.own).toHaveLength(1);
  });
});

describe("shortcuts and pages", () => {
  it("are kept for standard layouts too, pushed, and a copy takes the page but not the keys", async () => {
    S.setQuick("focus", { key: "Alt+Shift+KeyW" });
    S.setQuick("focus", { page: "boards" });
    S.setQuick("nothing", { page: "boards" }); // no such layout
    await S.sync();
    expect((server.layouts as { quick: unknown }).quick).toEqual({ focus: { key: "Alt+Shift+KeyW", page: "boards" } });
    const copy = S.duplicateLayout("focus")!;
    expect(S.getLayoutStore().doc.quick![copy]).toEqual({ page: "boards" });
    S.__resetLayoutStore(); // a new page load reads them from this browser
    expect(S.getLayoutStore().doc.quick!.focus).toEqual({ key: "Alt+Shift+KeyW", page: "boards" });
  });
});

describe("files", () => {
  it("exports and imports a layout, rejecting other files", () => {
    const text = S.layoutFileText("focus")!;
    const parsed = S.parseLayoutFile(text);
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const id = S.importLayout(parsed.layout);
    expect(S.getLayoutStore().doc.own.find((l) => l.id === id)!.name).toBe("Focus (2)");
    expect(S.parseLayoutFile("nope").ok).toBe(false);
    expect(S.parseLayoutFile('{"format":"x"}').ok).toBe(false);
    expect(S.parseLayoutFile(JSON.stringify({ format: "ppos-layout", version: 9, layout: {} })).ok).toBe(false);
    expect(S.parseLayoutFile(JSON.stringify({ format: "ppos-layout", version: 1, layout: { name: "no id" } })).ok).toBe(false);
  });
});
