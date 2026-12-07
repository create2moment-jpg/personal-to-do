import { describe, expect, it, vi } from "vitest";
import type { BoardItem } from "./board";
import { BoardSync, claimOutboxes, conflictCopy, mergeFields, mergeTableText, releaseOutboxes, replayAll, saveOutbox, takeLease, type ChangesResult, type Outbox, type SendError, type SyncEvents } from "./boardSync";
import { History, applyStep, diffStep, geometryStep } from "./boardHistory";

const sticky = (id: string, text = "", extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, z: 0, text, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: "r1", ...extra,
});
const err = (status: number, message: string, conflicts?: SendError["conflicts"]): SendError => Object.assign(new Error(message), { status, conflicts });
const ok = (ids: string[], extra: Partial<ChangesResult> = {}): ChangesResult => ({ version: 2, base_version: 1, revisions: Object.fromEntries(ids.map((i) => [i, "r2"])), dropped: [], rejected: [], ...extra });
const memStore = () => {
  const store = new Map<string, string>();
  return {
    store,
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => void store.set(k, v),
    removeItem: (k: string) => void store.delete(k),
    key: (n: number) => [...store.keys()][n] ?? null,
    get length() {
      return store.size;
    },
  };
};
function setup(items: BoardItem[], send: (u: Record<string, unknown>[], d: string[], b?: Record<string, string>) => Promise<ChangesResult>) {
  const state = { items };
  const events = { status: vi.fn(), conflict: vi.fn(), merged: vi.fn(), kept: vi.fn(), dropped: vi.fn(), gone: vi.fn(), rejected: vi.fn(), failed: vi.fn() } satisfies SyncEvents;
  const sync = new BoardSync(send, () => state.items, events);
  sync.reset(items, 1);
  return { sync, state, events };
}
const box = (up: Outbox["up"], del: Outbox["del"] = []): Outbox => ({ v: 2, at: 1, up, del });

describe("B4: text typed while a conflicting save is in flight is kept", () => {
  it("the conflict pair holds what is on screen when the 409 arrives, not what the save started with", async () => {
    const theirs = sticky("a", "other tab", { updated_at: "r9" });
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { sync, state, events } = setup([sticky("a", "S1")], async () => {
      await gate;
      throw err(409, "changed", [{ id: "a", current: theirs, fields: ["text"] }]);
    });
    state.items = [{ ...state.items[0]!, text: "S1 FIRST" }];
    sync.up.add("a");
    const done = sync.settle();
    state.items = [{ ...state.items[0]!, text: "S1 FIRST SECOND" }]; // typed while the save is in flight
    sync.up.add("a");
    release();
    await done;
    expect(events.conflict).toHaveBeenCalledTimes(1);
    const pair = events.conflict.mock.calls[0]![0][0];
    expect(pair.mine.text).toBe("S1 FIRST SECOND");
    expect(pair.theirs.text).toBe("other tab");
  });

  it("an in-flight edit that did not conflict is sent again afterwards", async () => {
    const sent: string[] = [];
    let first = true;
    const { sync, state } = setup([sticky("a", "S1")], async (u) => {
      sent.push(String(u[0]!.text));
      if (first) {
        first = false;
        state.items = [{ ...state.items[0]!, text: "S1 FIRST SECOND" }]; // typed while this request was out
        sync.up.add("a");
      }
      return ok(["a"]);
    });
    state.items = [{ ...state.items[0]!, text: "S1 FIRST" }];
    sync.up.add("a");
    await sync.settle();
    expect(sync.up.has("a")).toBe(true);
    await sync.settle();
    expect(sent).toEqual(["S1 FIRST", "S1 FIRST SECOND"]);
  });
});

describe("M2: the poll version is not moved past changes that were never loaded", () => {
  it("our own save advances it only when nobody saved in between", async () => {
    const { sync, state } = setup([sticky("a", "x"), sticky("b", "y")], async (u) => (u[0]!.id === "a" ? ok(["a"], { version: 5, base_version: 4 }) : ok(["b"], { version: 3, base_version: 2 })));
    state.items = state.items.map((i) => ({ ...i, x: 9 }));
    sync.up = new Set(["a"]);
    await sync.settle();
    expect(sync.version).toBe(1); // another tab saved versions 2..4 meanwhile: the poll must still see a difference
    sync.reset(state.items, 2);
    sync.up = new Set(["b"]);
    await sync.settle();
    expect(sync.version).toBe(3); // nobody else saved: moved on
  });
});

describe("a new item whose first answer was lost", () => {
  it("is not mistaken for a conflict with itself: the later text is saved on top", async () => {
    const calls: Record<string, unknown>[][] = [];
    let n = 0;
    const serverCopy = sticky("n", "hello", { updated_at: "r7" });
    const { sync, state, events } = setup([], async (u) => {
      calls.push(u);
      n++;
      if (n === 1) throw err(0, "Failed to fetch"); // reached the server, answer lost
      if (n === 2) throw err(409, "changed", [{ id: "n", current: serverCopy, fields: ["text"] }]); // the retry carries a longer text and no base
      return ok(["n"]);
    });
    state.items = [sticky("n", "hello", { updated_at: undefined })];
    sync.up.add("n");
    await sync.settle();
    state.items = [{ ...state.items[0]!, text: "hello world" }];
    sync.up.add("n");
    await sync.settle();
    expect(events.conflict).not.toHaveBeenCalled();
    expect(calls[2]).toEqual([{ id: "n", base: "r7", text: "hello world", base_values: { text: "hello" } }]);
    // and if the page closes in between, the outbox remembers what was sent so the replay can tell
    const { sync: s2, state: st2 } = setup([], async () => {
      throw err(0, "Failed to fetch");
    });
    st2.items = [sticky("n", "hello", { updated_at: undefined })];
    s2.up.add("n");
    await s2.settle();
    st2.items = [{ ...st2.items[0]!, text: "hello world" }];
    const ob = s2.outbox(st2.items);
    expect(ob.up[0]!.sent![0]!.text).toBe("hello");
    const r = replayAll([sticky("n", "hello", { updated_at: "r7" })], [ob]);
    expect(r.conflicts).toEqual([]);
    expect(r.items.find((i) => i.id === "n")!.text).toBe("hello world");
  });
});

describe("B3: one outbox per tab", () => {
  it("a tab's save never clears another tab's outbox", () => {
    const mem = memStore();
    saveOutbox("b1", box([{ item: sticky("a", "tab A offline text"), base: { rev: "r1", item: sticky("a", "") } }]), mem, "tabA");
    saveOutbox("b1", box([{ item: sticky("c", "tab B text"), base: null }]), mem, "tabB");
    saveOutbox("b1", null, mem, "tabB"); // tab B saved
    expect([...mem.store.keys()]).toEqual(["ppos-board-outbox:b1:tabA"]);
  });

  it("a reloaded tab replays every outbox of tabs that are gone, and leaves live tabs' outboxes alone", async () => {
    const mem = memStore();
    saveOutbox("b1", box([{ item: sticky("a", "from crashed tab"), base: { rev: "r1", item: sticky("a", "") } }]), mem, "dead");
    saveOutbox("b1", box([{ item: sticky("b", "from live tab"), base: { rev: "r1", item: sticky("b", "") } }]), mem, "live");
    saveOutbox("b1", box([{ item: sticky("c", "from this tab"), base: { rev: "r1", item: sticky("c", "") } }]), mem, "me");
    saveOutbox("other", box([{ item: sticky("z", "another board"), base: null }]), mem, "dead");
    const got = await claimOutboxes("b1", "me", { store: mem, now: 1000, alive: async (t) => t === "live" });
    expect(got.map((g) => g.tab).sort()).toEqual(["dead", "me"]);
    const r = replayAll([sticky("a", ""), sticky("b", ""), sticky("c", "")], got.map((g) => g.box));
    expect(r.items.map((i) => i.text)).toEqual(["from crashed tab", "", "from this tab"]);
    expect([...r.up].sort()).toEqual(["a", "c"]);
    // adopted outboxes stay until the server has the items
    expect(mem.store.has("ppos-board-outbox:b1:dead")).toBe(true);
    releaseOutboxes("b1", "me", got, mem);
    expect(mem.store.has("ppos-board-outbox:b1:dead")).toBe(false);
    expect(mem.store.has("ppos-board-outbox:b1:live")).toBe(true);
    expect(mem.store.has("ppos-board-outbox:b1:me")).toBe(true); // this tab's own is rewritten by its own saves
  });

  it("two live tabs do not replay the same orphan: a lease goes to one of them", async () => {
    const mem = memStore();
    saveOutbox("b1", box([{ item: sticky("a", "x"), base: { rev: "r1", item: sticky("a", "") } }]), mem, "dead");
    const dead = async () => false;
    const one = await claimOutboxes("b1", "tab1", { store: mem, now: 1000, alive: dead });
    const two = await claimOutboxes("b1", "tab2", { store: mem, now: 2000, alive: dead });
    expect(one.length).toBe(1);
    expect(two.length).toBe(0);
    // the lease ends, or the first tab renews it
    expect(takeLease("b1", "dead", "tab1", 15_000, mem)).toBe(true);
    expect((await claimOutboxes("b1", "tab2", { store: mem, now: 30_000, alive: dead })).length).toBe(0);
    expect((await claimOutboxes("b1", "tab2", { store: mem, now: 40_000, alive: dead })).length).toBe(1);
  });

  it("the single-key outbox of the older version is still replayed", async () => {
    const mem = memStore();
    mem.setItem("ppos-board-outbox:b1", JSON.stringify(box([{ item: sticky("a", "old key"), base: { rev: "r1", item: sticky("a", "") } }])));
    const got = await claimOutboxes("b1", "me", { store: mem, alive: async () => false });
    expect(got.length).toBe(1);
    expect(got[0]!.tab).toBe("");
  });
});

describe("tables and copies", () => {
  it("different cells of one table merge; the same cell does not", () => {
    expect(mergeTableText("a\tb\nc\td", "A\tb\nc\td", "a\tb\nc\tD")).toBe("A\tb\nc\tD");
    expect(mergeTableText("a\tb\nc\td", "A\tb\nc\td", "X\tb\nc\td")).toBeNull();
    expect(mergeTableText("a\tb", "a\tb\nc\td", "a\tB")).toBeNull();
    const cur = sticky("t", "A\tb\nc\td", { kind: "table" });
    expect(mergeFields(cur, { text: "a\tb\nc\tD" }, { text: "a\tb\nc\td" })).toEqual({ set: { text: "A\tb\nc\tD" }, clash: [] });
  });
  it("a conflict copy does not count the votes twice", () => {
    const copy = conflictCopy(sticky("a", "mine", { style: { votes: 4, size: "l" } }), sticky("a", "theirs"), "n1", 3);
    expect(copy.style).toEqual({ size: "l" });
    expect(copy.updated_at).toBeUndefined();
  });
});

describe("B2: undo only reverts this editor's own changes", () => {
  const edit = (items: BoardItem[], id: string, patch: Partial<BoardItem>) => items.map((i) => (i.id === id ? { ...i, ...patch } : i));

  it("undo after another tab's changes arrived leaves them alone", () => {
    const h = new History();
    let items = [sticky("s1", "one"), sticky("s2", "two")];
    const typed = edit(items, "s1", { text: "S1" });
    h.record(diffStep(items, typed));
    items = typed;
    // another tab edited s2 and added s3, a reload brought them in
    items = [...edit(items, "s2", { text: "two (tab B)" }), sticky("s3", "created in tab B")];
    for (let n = 0; n < 2; n++) {
      const step = h.undo.pop();
      if (!step) break;
      items = applyStep(items, step, "undo").items;
    }
    expect(items.map((i) => i.text)).toEqual(["one", "two (tab B)", "created in tab B"]);
  });

  it("a field changed elsewhere since stays; the others are undone", () => {
    const base = [sticky("a", "t", { x: 0, y: 0 })];
    const mine = edit(base, "a", { x: 50, y: 50 });
    const step = diffStep(base, mine)!;
    const theirs = edit(mine, "a", { x: 300 }); // moved elsewhere
    const r = applyStep(theirs, step, "undo");
    expect(r.items[0]).toMatchObject({ x: 300, y: 0 });
    expect(r.skipped).toBe(1);
  });

  it("m2: undoing a table cell works when another tab changed a different cell", () => {
    const t0 = sticky("t", "a\tb\nc\td", { kind: "table" });
    const mine = { ...t0, text: "a\tb\nc\td mine" };
    const step = diffStep([t0], [mine])!;
    const theirs = { ...mine, text: "a theirs\tb\nc\td mine" }; // the other tab typed into (0,0)
    const r = applyStep([theirs], step, "undo");
    expect(r.items[0]!.text).toBe("a theirs\tb\nc\td");
    expect(r.changed).toBe(true);
    const same = applyStep([{ ...mine, text: "a\tb\nc\td other" }], step, "undo"); // the same cell: theirs stays
    expect(same.changed).toBe(false);
    expect(same.skipped).toBe(1);
  });

  it("m1: undo says which values it expects, so a stale screen cannot revert another tab's move or colour", () => {
    const base = [sticky("a", "t", { x: 330, color: "blue", style: { size: "m" } })];
    const mine = edit(edit(base, "a", { x: 120, color: "yellow" }), "a", { style: { size: "s" } });
    const step = diffStep(base, mine)!;
    const r = applyStep(mine, step, "undo");
    expect(r.guards.get("a")).toEqual({ x: { expect: 120, to: 330 }, color: { expect: "yellow", to: "blue" }, style: { expect: { size: "s" }, to: { size: "m" } } });
  });

  it("undoing the creation of an item deletes it only while nobody has typed into it", () => {
    const made = sticky("n", "", { updated_at: undefined });
    const step = diffStep([], [made])!;
    expect(applyStep([made], step, "undo").items).toEqual([]);
    const typedElsewhere = { ...made, text: "typed by tab B" };
    const r = applyStep([typedElsewhere], step, "undo");
    expect(r.items).toEqual([typedElsewhere]);
    expect(r.changed).toBe(false);
  });

  it("undo of a delete brings the item back (once), redo deletes it again; votes undo as a difference", () => {
    const a = sticky("a", "x");
    const del = diffStep([a], [])!;
    const back = applyStep([], del, "undo");
    expect(back.items.map((i) => i.id)).toEqual(["a"]);
    expect(applyStep(back.items, del, "redo").items).toEqual([]);
    const voted = diffStep([sticky("v", "", { style: {} })], [sticky("v", "", { style: { votes: 1 } })])!;
    const others = sticky("v", "", { style: { votes: 3 } }); // two more dots from another tab
    expect(applyStep([others], voted, "undo").items[0]!.style.votes).toBe(2);
  });
});


describe("NB2: a drag step holds only what was dragged", () => {
  const it0 = (id: string, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, z: 0, text: id, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
  it("leaves out another tab's text and colour that arrived during the gesture, and keeps only x and y", () => {
    const start = [it0("s1"), it0("s2")];
    // during the drag: s1 was moved by us, s2 was replaced by a merged copy (other tab's text), s1 also got a remote colour
    const now = [it0("s1", { x: 40, y: 10, color: "pink" }), it0("s2", { text: "B wrote this", color: "blue" })];
    const step = geometryStep(start, now, new Set(["s1"]))!;
    expect(Object.keys(step.after)).toEqual(["s1"]);
    expect(step.before.s1).toMatchObject({ x: 0, y: 0, color: "pink" }); // only the geometry goes back
    const undone = applyStep(now, step, "undo");
    expect(undone.items.find((i) => i.id === "s1")).toMatchObject({ x: 0, y: 0, color: "pink" });
    expect(undone.items.find((i) => i.id === "s2")).toMatchObject({ text: "B wrote this", color: "blue" });
    expect(undone.guards.has("s2")).toBe(false); // so no guard that would match the server's other-tab text
  });
  it("is empty when nothing moved", () => {
    const a = [it0("s1")];
    expect(geometryStep(a, [it0("s1", { text: "remote" })], new Set(["s1"]))).toBeNull();
  });
});
