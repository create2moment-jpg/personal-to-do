import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyChange, MAX_OWN_LAYOUTS, mergeDocs, normalizeLayout, parseLayoutsDoc, stable, uniqueName, wireDoc } from "./layoutModel";
import { createLayoutStore, syncText } from "./layoutStore";
import { BALANCED } from "./layoutStandard";

/** What must never happen to someone's layouts, one situation at a time. (layoutStore.model.test.ts mixes them at random.) */

type Raw = Record<string, unknown>;
type Kit = ReturnType<typeof createLayoutStore>;

const box = (map = new Map<string, string>(), changed: (k: string) => void = () => undefined) => ({
  map,
  get: (k: string) => map.get(k) ?? null,
  set: (k: string, v: string | null) => {
    if (v === null) map.delete(k);
    else map.set(k, v);
    changed(k);
    return true;
  },
  keys: () => [...map.keys()],
});

class Server {
  raw: unknown = {};
  patches: Raw[] = [];
  down = false;
  ms = 20;
  refuse: number | null = null;
  wait = () => new Promise((r) => setTimeout(r, this.ms));
  load = async () => {
    await this.wait();
    if (this.down) throw new Error("Failed to fetch");
    return { layouts: structuredClone(this.raw), layouts_rev: stable(this.raw) };
  };
  save = async (c: { layouts: Raw; expected_layouts_rev?: string }) => {
    await this.wait();
    if (this.down) throw new Error("Failed to fetch");
    if (this.refuse) throw Object.assign(new Error("no"), { status: this.refuse });
    if (c.expected_layouts_rev !== stable(this.raw)) throw Object.assign(new Error("changed"), { status: 409 });
    this.raw = structuredClone(c.layouts);
    this.patches.push(structuredClone(c.layouts));
    return { layouts: structuredClone(this.raw), layouts_rev: stable(this.raw) };
  };
  own = () => ((this.raw as Raw).own ?? []) as { id: string; name: string; sidebar: { mode: string; hidden: string[] } }[];
}

interface Shown {
  text: string;
  undo?: () => void;
}
/** A browser: its windows share one storage and hear about each other's writes. */
function browser(server: Server) {
  const windows: { kit: Kit }[] = [];
  const shown: Shown[] = [];
  const errors: string[] = [];
  let acting: Kit | null = null;
  const local = box(new Map(), (k) => {
    const from = acting;
    for (const w of windows) if (w.kit !== from) setTimeout(() => w.kit.onStorage(k), 1);
  });
  const open = (session = box()) => {
    const w = {} as { kit: Kit };
    w.kit = createLayoutStore({
      local: {
        ...local,
        set: (k, v) => {
          acting = w.kit ?? null;
          try {
            return local.set(k, v);
          } finally {
            acting = null;
          }
        },
      },
      session,
      load: server.load,
      save: server.save,
      onSettings: (s) => void setTimeout(() => w.kit.adoptServerLayouts(s.layouts), 0),
      lastSettings: () => undefined,
      toast: (text, o) => void shown.push({ text, undo: o?.action?.onClick }),
      error: (text) => void errors.push(text),
      width: () => 1920,
    });
    windows.push(w);
    return w.kit;
  };
  return { open, local, shown, errors };
}

const mode = (k: Kit, m: "always" | "hover" | "icons") => k.updateActive((l) => ({ ...l, sidebar: { ...l.sidebar, mode: m } }));
const hide = (k: Kit, id: string) => k.updateActive((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: [...l.sidebar.hidden, id] } }));
const later = (ms = 3000) => vi.advanceTimersByTimeAsync(ms);
const names = (k: Kit) => k.get().doc.own.map((l) => l.name);

let server: Server;
beforeEach(() => {
  vi.useFakeTimers();
  server = new Server();
});
afterEach(() => vi.useRealTimers());

describe("two windows of one browser", () => {
  it("the other window waking up does not bring back an older version or make a copy", async () => {
    const b = browser(server);
    const A = b.open();
    const B = b.open();
    A.createFrom("balanced", "Desk");
    await later();
    mode(A, "icons");
    await later(5); // B hears of it before it is on the server
    mode(A, "hover");
    void B.sync();
    await later();
    void B.sync();
    void A.sync();
    await later();
    expect(names(A)).toEqual(["Desk"]);
    expect(names(B)).toEqual(["Desk"]);
    expect(A.get().active.sidebar.mode).toBe("hover");
    expect(B.get().active.sidebar.mode).toBe("hover");
    expect(server.own().map((l) => [l.name, l.sidebar.mode])).toEqual([["Desk", "hover"]]);
  });
  it("a change in each window is kept, also without a connection and when the first one closes", async () => {
    const b = browser(server);
    const A = b.open();
    const B = b.open();
    A.createFrom("balanced", "Desk");
    await later();
    server.down = true;
    mode(A, "icons");
    await later(10);
    hide(B, "people");
    A.onLeave();
    A.stop();
    await later();
    expect(B.get().sync).toBe("offline");
    server.down = false;
    await later(130_000);
    expect(server.own()).toHaveLength(1);
    expect(server.own()[0]!.sidebar).toMatchObject({ mode: "icons", hidden: ["people"] });
  });
  it("an old answer that arrives late changes nothing", async () => {
    const b = browser(server);
    const A = b.open();
    A.createFrom("balanced", "Desk");
    await later();
    const old = structuredClone(server.raw);
    mode(A, "icons");
    await later();
    A.adoptServerLayouts(old);
    await later();
    expect(names(A)).toEqual(["Desk"]);
    expect(A.get().active.sidebar.mode).toBe("icons");
  });
});

describe("two devices", () => {
  it("saving at the same moment keeps both layouts", async () => {
    const A = browser(server).open();
    const B = browser(server).open();
    await later();
    A.createFrom("balanced", "From A");
    B.createFrom("focus", "From B");
    await later();
    void A.sync();
    void B.sync();
    await later();
    expect(server.own().map((l) => l.name).sort()).toEqual(["From A", "From B"]);
    expect(names(A).sort()).toEqual(["From A", "From B"]);
    expect(names(B).sort()).toEqual(["From A", "From B"]);
  });
  it("a deletion reaches the other device; a layout that is merely missing is put back", async () => {
    const A = browser(server).open();
    const B = browser(server).open();
    const id = A.createFrom("balanced", "One")!;
    A.createFrom("balanced", "Two");
    await later();
    void B.sync();
    await later();
    A.deleteLayout(id);
    await later();
    void B.sync();
    await later();
    expect(names(B)).toEqual(["Two"]);
    (server.raw as Raw).own = []; // lost, not deleted
    void B.sync();
    await later();
    expect(server.own().map((l) => l.name)).toEqual(["Two"]);
  });
  it("the same layout changed on both: the newer stays, the other is kept once", async () => {
    const A = browser(server).open();
    const B = browser(server).open();
    const id = A.createFrom("balanced", "Desk")!;
    await later();
    void B.sync();
    await later();
    B.activate(id);
    mode(A, "icons");
    mode(B, "hover");
    for (let i = 0; i < 4; i++) {
      await later();
      void A.sync();
      void B.sync();
    }
    await later();
    expect(server.own().map((l) => l.sidebar.mode).sort()).toEqual(["hover", "icons"]);
    expect(stable(A.get().doc)).toBe(stable(B.get().doc));
  });
});

describe("a restored backup", () => {
  it("from before layouts existed: the layouts of this browser stay and are saved again", async () => {
    const A = browser(server).open();
    const id = A.createFrom("balanced", "Desk")!;
    A.setWorkspaceDefault(id);
    await later();
    server.raw = {};
    void A.sync();
    await later();
    expect(names(A)).toEqual(["Desk"]);
    expect(server.own().map((l) => l.name)).toEqual(["Desk"]);
    expect((server.raw as Raw).defaultId).toBe(id);
  });
  it("with an older version: that one is back and the newer one is a copy; a layout deleted since is back", async () => {
    const A = browser(server).open();
    A.createFrom("balanced", "Desk");
    const other = A.duplicateLayout("focus", "Calm")!;
    await later();
    const backup = structuredClone(server.raw);
    mode(A, "icons");
    A.deleteLayout(other);
    await later();
    server.raw = backup;
    void A.sync();
    await later();
    const byName = Object.fromEntries(server.own().map((l) => [l.name, l.sidebar.mode]));
    expect(byName).toEqual({ Desk: "always", Calm: "always", "Desk (before the restore)": "icons" });
  });
});

describe("the copy kept after a restore", () => {
  const own = (d: ReturnType<typeof mergeDocs>) => d.doc.own.map((l) => [l.id, l.name]);
  const at = (id: string, name: string, m: string, t: number) => normalizeLayout({ ...BALANCED, id, name, rev: t, seen: { b: t }, sidebar: { mode: m, order: [], hidden: [] } })!;
  const doc = (...l: ReturnType<typeof at>[]) => ({ schema: 1, own: l, defaultId: "balanced" });
  it("is made even when a duplicate looks the same: that one may be deleted", () => {
    const newer = at("a", "Desk", "icons", 5);
    const twin = at("t", "Twin", "icons", 6);
    const m = mergeDocs(doc(newer, twin), doc(newer, twin), doc(at("a", "Desk", "always", 2), twin));
    expect(m.restored).toEqual(["Desk"]);
    expect(own(m).map((x) => x[1]).sort()).toEqual(["Desk", "Desk (before the restore)", "Twin"]);
  });
  it("is made again when the earlier copy was deleted on the server", () => {
    const newer = at("a", "Desk", "icons", 5);
    const older = at("a", "Desk", "always", 2);
    const copy = mergeDocs(doc(newer), doc(newer), doc(older)).doc.own.find((l) => l.id !== "a")!;
    const gone = { ...doc(older), deleted: [{ id: copy.id, rev: copy.rev + 1, at: "" }] };
    const m = mergeDocs(doc(newer, copy), doc(newer, copy), gone);
    expect(own(m).map((x) => x[1])).toEqual(["Desk", "Desk (before the restore)"]);
  });
});

describe("long names", () => {
  const long = "n".repeat(60);
  it("keep their number and what kind of copy they are, within 60 characters", async () => {
    expect(uniqueName(long, [long])).toBe(`${"n".repeat(56)} (2)`);
    expect(uniqueName(`${"😀".repeat(60)}`, ["😀".repeat(60)])).toBe(`${"😀".repeat(56)} (2)`);
    const A = browser(server).open();
    A.duplicateLayout(A.createFrom("balanced", long)!);
    A.duplicateLayout(A.get().doc.own[0]!.id);
    await later();
    expect(names(A)).toEqual([long, `${"n".repeat(53)} (copy)`, `${"n".repeat(49)} (copy) (2)`]);
    expect(server.own().map((l) => l.name)).toEqual(names(A));
  });
});

describe("limits and refusals", () => {
  it("a conflict that never ends is asked about less and less, said once, and saved when it is over", async () => {
    const b = browser(server);
    let asked = 0;
    const save = server.save;
    server.refuse = 409;
    server.save = async (c) => {
      asked++;
      return save(c);
    };
    const B = b.open();
    B.createFrom("balanced", "Desk");
    await later(60_000);
    expect(asked).toBeLessThan(25);
    expect(B.get().sync).toBe("refused");
    expect(syncText(B.get())).toMatch(/keep changing/);
    expect(b.errors).toHaveLength(1);
    server.refuse = null;
    await later(130_000);
    expect(B.get().sync).toBe("idle");
    expect(server.own().map((l) => l.name)).toEqual(["Desk"]);
  });
  it("says there is no room before adding, and goes on saving everything else", async () => {
    const b = browser(server);
    const A = b.open();
    const desk = A.createFrom("balanced", "Desk")!;
    for (let i = 1; i < MAX_OWN_LAYOUTS; i++) A.duplicateLayout("wide");
    await later();
    expect(b.errors).toEqual([]);
    expect(A.duplicateLayout("wide")).toBeNull();
    expect(A.createFrom("wide", "More")).toBeNull();
    expect(b.errors[0]).toMatch(/60 layouts, the most that can be kept/);
    const file = A.parseLayoutFile(A.layoutFileText("focus")!);
    expect(file.ok).toBe(false);
    A.startEdit("focus");
    A.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: [] } }));
    const res = await A.saveDraft();
    expect(res).toMatchObject({ ok: false, conflict: false, reason: "limit" });
    expect(A.get().draft).not.toBeNull(); // the work is still there
    A.cancelEdit();
    A.activate(desk);
    mode(A, "icons");
    await later();
    expect(A.get().sync).toBe("idle");
    expect(server.own().find((l) => l.id === desk)!.sidebar.mode).toBe("icons");
  });
  it("two devices with too many together: says so, keeps everything here, and saves once there is room", async () => {
    const A = browser(server).open();
    const b = browser(server);
    const B = b.open();
    await later();
    server.down = true;
    for (let i = 0; i < 40; i++) A.duplicateLayout("wide", "A");
    for (let i = 0; i < 21; i++) B.duplicateLayout("focus", "B");
    server.down = false;
    void A.sync();
    await later();
    void B.sync();
    await later();
    expect(B.get().sync).toBe("refused");
    expect(syncText(B.get())).toMatch(/Kept in this browser only.*60/);
    expect(syncText(B.get())).not.toMatch(/when the server is back/);
    expect(B.get().doc.own).toHaveLength(61);
    expect(b.errors).toHaveLength(1);
    B.deleteLayout(B.get().doc.own[0]!.id);
    await later();
    expect(B.get().sync).toBe("idle");
    expect(server.own()).toHaveLength(60);
  });
  it("a refusal is not called offline", async () => {
    const A = browser(server).open();
    server.refuse = 422;
    A.createFrom("balanced", "Desk");
    await later();
    expect(A.get().sync).toBe("refused");
    server.refuse = 503;
    void A.sync();
    await later(100);
    expect(A.get().sync).toBe("offline");
    server.refuse = null;
    await later(130_000);
    expect(A.get().sync).toBe("idle");
    expect(server.own()).toHaveLength(1);
  });
});

describe("a document that cannot be read", () => {
  it("keeps this browser's layouts, never writes over it, and goes on when it can be read again", async () => {
    const A = browser(server).open();
    A.createFrom("balanced", "Desk");
    await later();
    const good = structuredClone(server.raw);
    server.raw = "garbage";
    void A.sync();
    await later();
    expect(A.get().problem).toMatch(/could not be read/);
    expect(A.unreadableText()).toBe('"garbage"');
    expect(names(A)).toEqual(["Desk"]);
    mode(A, "icons");
    await later();
    expect(server.raw).toBe("garbage");
    server.raw = good;
    void A.sync();
    await later();
    expect(A.get().problem).toBeNull();
    expect(server.own()[0]!.sidebar.mode).toBe("icons");
  });
  it("Start fresh does not replace a document that can be read by now", async () => {
    server.raw = "garbage";
    const A = browser(server).open();
    void A.sync();
    await later();
    const good = { schema: 1, own: [{ id: "x", name: "Good" }], defaultId: "x" };
    server.raw = good;
    void A.startFresh();
    await later();
    expect(server.raw).toEqual(good);
    expect(server.patches).toEqual([]);
    expect(names(A)).toEqual(["Good"]);
    expect(A.get().problem).toBeNull();
  });
  it("Start fresh replaces one that cannot be read, once asked", async () => {
    server.raw = "garbage";
    const A = browser(server).open();
    void A.sync();
    await later();
    void A.startFresh();
    await later();
    expect(server.raw).toEqual({});
    expect(A.get().problem).toBeNull();
  });
});

describe("edit mode belongs to its tab", () => {
  const session = () => box();
  it("a reload goes on; another tab and a duplicated tab do not start editing", async () => {
    const b = browser(server);
    const s = session();
    const A = b.open(s);
    A.createFrom("balanced", "Desk");
    A.startEdit();
    A.editDraft((l) => ({ ...l, name: "Desk 2" }));
    const other = b.open();
    expect(other.get().draft).toBeNull();
    expect(other.leftoverDraft()).toBeNull(); // still being edited over there
    const twin = b.open(box(new Map(s.map))); // Duplicate tab copies the session storage
    expect(twin.get().draft).toBeNull();
    A.onLeave();
    A.stop();
    const again = b.open(s);
    expect(again.get().draft?.layout.name).toBe("Desk 2");
  });
  it("a draft whose tab was closed is offered, and only once", async () => {
    const b = browser(server);
    const A = b.open();
    A.createFrom("balanced", "Desk");
    A.startEdit();
    A.editDraft((l) => ({ ...l, name: "Desk 2" }));
    A.onLeave();
    A.stop();
    const B = b.open();
    const C = b.open();
    expect(B.get().draft).toBeNull();
    const go = vi.fn();
    B.offerLeftoverDraft(go);
    expect(b.shown.at(-1)!.text).toBe("Resume editing “Desk 2”?");
    b.shown.at(-1)!.undo!();
    expect(go).toHaveBeenCalled();
    expect(B.get().draft?.layout.name).toBe("Desk 2");
    expect(C.resumeLeftoverDraft()).toBe(false);
  });
  it("a draft whose tab crashed is offered after a while; Discard is the only thing that removes it", async () => {
    const b = browser(server);
    const A = b.open();
    A.startEdit();
    A.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, hidden: ["people"] } }));
    A.stop(); // no goodbye
    const B = b.open();
    expect(B.leftoverDraft()).toBeNull();
    await later(200_000);
    expect(B.leftoverDraft()).not.toBeNull();
    B.discardLeftoverDraft();
    expect(B.leftoverDraft()).toBeNull();
  });
});

describe("small changes to a standard layout", () => {
  it("reuse your copy of it: one change is made there and the rest of the copy stays", async () => {
    const b = browser(server);
    const A = b.open();
    hide(A, "people");
    mode(A, "icons");
    expect(names(A)).toEqual(["Balanced (mine)"]);
    A.activate("balanced");
    hide(A, "sprint");
    expect(names(A)).toEqual(["Balanced (mine)"]);
    expect(A.get().active.sidebar).toMatchObject({ mode: "icons", hidden: ["people", "sprint"] });
    b.shown.at(-1)!.undo!();
    expect(A.get().activeId).toBe("balanced");
    expect(A.get().doc.own[0]!.sidebar.hidden).toEqual(["people"]);
  });
  it("a moved widget is moved in the copy, not the whole arrangement", () => {
    const w = (l: typeof BALANCED, id: string) => l.pages.today!.widgets.find((x) => x.id === id)!;
    const mine = structuredClone(BALANCED);
    w(mine, "timeline").hidden = true;
    const after = structuredClone(BALANCED);
    w(after, "tray").w = 5;
    const out = applyChange(BALANCED, after, mine);
    expect(w(out, "tray").w).toBe(5);
    expect(w(out, "timeline").hidden).toBe(true);
  });
});

describe("Cancel and Undo", () => {
  it("Cancel during a slow save saves nothing", async () => {
    const A = browser(server).open();
    A.createFrom("balanced", "Desk");
    await later();
    A.startEdit();
    A.editDraft((l) => ({ ...l, name: "Changed" }));
    server.ms = 3000;
    const p = A.saveDraft();
    await later(100);
    A.cancelEdit();
    await later(20_000);
    expect(await p).toMatchObject({ ok: false, conflict: false, reason: "cancelled" });
    expect(names(A)).toEqual(["Desk"]);
    expect(server.own().map((l) => l.name)).toEqual(["Desk"]);
  });
  it("a save does not wait for ever, and takes what was changed while it waited", async () => {
    const A = browser(server).open();
    A.createFrom("balanced", "Desk");
    await later();
    A.startEdit();
    A.editDraft((l) => ({ ...l, name: "One" }));
    server.ms = 60_000;
    const p = A.saveDraft();
    await later(100);
    A.editDraft((l) => ({ ...l, name: "Two" }));
    await later(5000);
    expect(await p).toMatchObject({ ok: true });
    expect(names(A)).toEqual(["Two"]);
  });
  it("editing another layout and cancelling leaves the active one active; saving makes it active", async () => {
    const A = browser(server).open();
    const one = A.createFrom("balanced", "One")!;
    const two = A.duplicateLayout("focus", "Two")!;
    A.startEdit(two);
    expect(A.get().effective.name).toBe("Two");
    A.cancelEdit();
    expect(A.get().activeId).toBe(one);
    A.startEdit(two);
    A.editDraft((l) => ({ ...l, name: "Two!" }));
    const p = A.saveDraft();
    await later();
    expect(await p).toMatchObject({ ok: true, id: two });
    expect(A.get().activeId).toBe(two);
  });
  it("Undo of a deletion brings back that layout and leaves later work alone", async () => {
    const b = browser(server);
    const A = b.open();
    const one = A.createFrom("balanced", "One")!;
    const two = A.duplicateLayout("focus", "Two")!;
    A.setWorkspaceDefault(one);
    A.deleteLayout(one);
    const undo = b.shown.at(-1)!.undo!;
    A.renameLayout(two, "Two, renamed");
    A.duplicateLayout("wide", "Three");
    A.activate(two);
    await later();
    undo();
    await later();
    expect(names(A)).toEqual(["One", "Two, renamed", "Three"]);
    expect(A.get().activeId).toBe(two);
    expect(A.get().doc.defaultId).toBe(one);
    expect(server.own()).toHaveLength(3);
  });
  it("Undo of “saved as your own layout” keeps the copy when it was changed further", () => {
    const b = browser(server);
    const A = b.open();
    hide(A, "people");
    const undo = b.shown.at(-1)!.undo!;
    hide(A, "sprint");
    undo();
    expect(A.get().activeId).toBe("balanced");
    expect(names(A)).toEqual(["Balanced (mine)"]);
  });
});

describe("data of a newer version", () => {
  const newer = () => ({
    schema: 7,
    theme: { hue: 3 },
    own: [
      { id: "a", name: "A", schema: 7, orbit: [1, 2], sidebar: { mode: "floating", order: [], hidden: [], glow: true }, pages: { today: { widgets: [{ id: "hero", x: 0, y: 0, w: 12, h: 12, tilt: 4 }], gap: 2 }, orbit: { widgets: [], rings: 9 } } },
      { kind: "folder", items: ["a"] },
      { id: 5, name: "Numbered" },
    ],
    defaultId: "a",
  });
  it("survives any number of saves of something else, exactly as it was", async () => {
    server.raw = newer();
    const A = browser(server).open();
    await later();
    void A.sync();
    await later();
    for (let i = 0; i < 4; i++) {
      A.duplicateLayout("wide", `Mine ${i}`);
      await later();
    }
    A.stop();
    const raw = server.raw as ReturnType<typeof newer>;
    expect(server.patches).toHaveLength(4);
    expect(raw.theme).toEqual({ hue: 3 });
    expect(raw.schema).toBe(7);
    expect(raw.own[0]).toEqual(newer().own[0]);
    expect(raw.own.slice(-2)).toEqual(newer().own.slice(-2));
    expect(raw.own).toHaveLength(7);
  });
  it("keeps unknown fields of a layout that is changed", () => {
    const { doc } = parseLayoutsDoc(newer());
    const l = doc.own[0]!;
    const out = wireDoc({ ...doc, own: [{ ...l, name: "B" }] }).own as Raw[];
    expect(out[0]).toMatchObject({ name: "B", orbit: [1, 2], sidebar: { glow: true }, pages: { today: { gap: 2 }, orbit: { rings: 9 } } });
    expect((out[0]!.pages as { today: { widgets: Raw[] } }).today.widgets.find((w) => w.id === "hero")).toMatchObject({ tilt: 4 });
  });
  it("an entry of a newer version that was changed there is not kept twice", () => {
    const old = parseLayoutsDoc({ own: [{ id: "balanced", v: 1 }] }).doc;
    const next = parseLayoutsDoc({ own: [{ id: "balanced", v: 2 }] }).doc;
    expect(mergeDocs(old, old, next).doc.unreadable).toEqual([{ id: "balanced", v: 2 }]);
  });
  it("a name is never cut through an emoji", () => {
    const l = normalizeLayout({ id: "a", name: `${"x".repeat(59)}😀 tail` })!;
    expect(l.name).toBe(`${"x".repeat(59)}😀`);
  });
});
