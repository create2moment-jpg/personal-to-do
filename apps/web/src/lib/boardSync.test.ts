import { describe, expect, it, vi } from "vitest";
import type { BoardItem } from "./board";
import { BoardSync, CHUNK, conflictCopy, mergeFields, mergeStyle, patchOf, claimOutboxes, replayOutbox, saveOutbox, type ChangesResult, type SendError, type SyncEvents } from "./boardSync";

const sticky = (id: string, text = "", extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, z: 0, text, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: "r1", ...extra,
});
const err = (status: number, message: string, conflicts?: SendError["conflicts"]): SendError => Object.assign(new Error(message), { status, conflicts });
const ok = (ids: string[], extra: Partial<ChangesResult> = {}): ChangesResult => ({ version: 2, revisions: Object.fromEntries(ids.map((i) => [i, "r2"])), dropped: [], rejected: [], ...extra });

function setup(items: BoardItem[], send: (u: Record<string, unknown>[], d: string[]) => Promise<ChangesResult>) {
  const state = { items };
  const events = { status: vi.fn(), conflict: vi.fn(), merged: vi.fn(), dropped: vi.fn(), gone: vi.fn(), rejected: vi.fn(), failed: vi.fn() } satisfies SyncEvents;
  const sync = new BoardSync(send, () => state.items, events);
  sync.reset(items, 1);
  return { sync, state, events };
}

describe("board save queue", () => {
  it("sends only the changed fields with the revision they were based on", () => {
    const base = sticky("a", "hello");
    const moved = { ...base, x: 40 };
    expect(patchOf(moved, { rev: "r1", item: base })).toEqual({ id: "a", base: "r1", x: 40, base_values: { x: 0 } });
    expect(patchOf(sticky("new"), undefined)).toMatchObject({ id: "new", kind: "sticky", text: "" }); // a new item goes whole
    expect(patchOf(sticky("new"), undefined)).not.toHaveProperty("base");
  });

  it("a stale move after another tab edited the text sends no text", async () => {
    const sent: Record<string, unknown>[][] = [];
    const { sync, state } = setup([sticky("a", "One")], async (u) => (sent.push(u), ok(["a"])));
    state.items = [{ ...state.items[0]!, x: 90 }];
    sync.up.add("a");
    await sync.settle();
    expect(sent[0]).toEqual([{ id: "a", base: "r1", x: 90, base_values: { x: 0 } }]);
  });

  it("on a 409 gives both versions to the screen and still saves the rest", async () => {
    const theirs = sticky("a", "typed elsewhere", { updated_at: "r9" });
    const calls: string[][] = [];
    const { sync, state, events } = setup([sticky("a", "mine"), sticky("b", "also")], async (u) => {
      calls.push(u.map((x) => x.id as string));
      if (u.some((x) => x.id === "a")) throw err(409, "changed", [{ id: "a", current: theirs }]);
      return ok(["b"]);
    });
    state.items = state.items.map((i) => ({ ...i, text: i.text + "!" }));
    sync.up = new Set(["a", "b"]);
    await sync.settle();
    expect(calls).toEqual([["a", "b"], ["b"]]);
    expect(events.conflict).toHaveBeenCalledWith([{ mine: { ...sticky("a", "mine!"), updated_at: "r1" }, theirs, fields: [] }]);
    expect(events.status).toHaveBeenLastCalledWith("saved");
    expect(sync.dirty).toBe(false);
  });

  it("one rejected item (422) is reported and dropped from the queue; the others save", async () => {
    const { sync, state, events } = setup([sticky("a"), sticky("b"), sticky("c")], async (u) => {
      if (u.length > 1 || u[0]!.id === "b") throw err(422, "item text is too long");
      return ok([u[0]!.id as string]);
    });
    state.items = state.items.map((i) => ({ ...i, x: 5 }));
    sync.up = new Set(["a", "b", "c"]);
    await sync.settle();
    expect(events.rejected).toHaveBeenCalledWith([{ id: "b", reason: "item text is too long" }]);
    expect(sync.dirty).toBe(false); // nothing is stuck in the queue
    expect(events.status).toHaveBeenLastCalledWith("saved");
    expect(events.failed).not.toHaveBeenCalled();
  });

  it("keeps changes for a retry when the server is unreachable or locked, and reports dropped items", async () => {
    let n = 0;
    const { sync, state, events } = setup([sticky("a")], async () => {
      if (n++ === 0) throw err(0, "Failed to fetch");
      return ok(["a"], { dropped: ["gone"] });
    });
    state.items = [{ ...state.items[0]!, text: "x" }];
    sync.up.add("a");
    await sync.settle();
    expect(events.status).toHaveBeenLastCalledWith("error");
    expect(sync.up.has("a")).toBe(true);
    await sync.settle();
    expect(events.dropped).toHaveBeenCalledWith(["gone"]);
    expect(events.status).toHaveBeenLastCalledWith("saved");
  });

  it("a quick reload: the outbox puts unsaved edits back on top of the server copy", async () => {
    const mem = memStore();
    const box = { v: 2 as const, at: 1, up: [{ item: sticky("new", "typed just now", { updated_at: undefined }), base: null }], del: [{ id: "old", rev: "r1" }] };
    saveOutbox("b1", box, mem, "tabA");
    const taken = (await claimOutboxes("b1", "tabA", { store: mem, alive: async () => false }))[0]!.box;
    const r = replayOutbox([sticky("old"), sticky("keep", "server")], taken);
    expect(r.items.map((i) => i.id).sort()).toEqual(["keep", "new"]);
    expect(r.changed).toBe(2);
  });
});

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

describe("field-level merge (the same rules as the server)", () => {
  const cur = sticky("a", "One", { x: 300 }); // another tab moved it
  it("N1: typing in a tab that did not move the item merges with the other tab's move", () => {
    const { set, clash } = mergeFields(cur, { text: "One - typed" }, { text: "One" });
    expect(clash).toEqual([]);
    expect(set).toEqual({ text: "One - typed" });
  });
  it("the same edit made twice is a no-op", () => {
    expect(mergeFields(cur, { text: "One" }, { text: "Zero" })).toEqual({ set: {}, clash: [] });
  });
  it("a text change on both sides is a conflict on that field only; position is last writer wins", () => {
    const theirs = sticky("a", "Their words", { x: 300 });
    const r = mergeFields(theirs, { text: "My words", x: 5 }, { text: "One", x: 0 });
    expect(r.clash).toEqual(["text"]);
    expect(r.set).toEqual({ x: 5 });
  });
  it("style merges key by key and votes add up", () => {
    expect(mergeStyle({}, { votes: 1 }, { votes: 1, size: "l" })).toEqual({ votes: 2, size: "l" }); // both voted once (N11)
    expect(mergeStyle({ votes: 1 }, { votes: 2 }, { votes: 2 })).toEqual({ votes: 3 }); // +1 elsewhere, +1 here
    expect(mergeStyle({ votes: 1 }, { votes: 3 }, { votes: 2 })).toEqual({ votes: 4 }); // +2 elsewhere, +1 here
    expect(mergeStyle({ pinned: true }, { pinned: true, size: "s" }, {})).toEqual({ size: "s" }); // unpin keeps their size
  });
  it("without a base value, content is never overwritten blindly", () => {
    expect(mergeFields(cur, { text: "x" }, undefined).clash).toEqual(["text"]);
    expect(mergeFields(cur, { x: 1 }, undefined).set).toEqual({ x: 1 });
  });
  it("a conflict copy keeps the user's text next to the other version", () => {
    const mine = sticky("a", "Mine", { updated_at: "r1" });
    const copy = conflictCopy(mine, sticky("a", "Theirs", { x: 300 }), "c1", 9);
    expect(copy).toMatchObject({ id: "c1", text: "Mine", x: 300 + 100 + 16, z: 9 });
    expect(copy).not.toHaveProperty("updated_at");
  });
});

describe("saving more than the server takes at once", () => {
  it("N5: 3,000 changed items go out in chunks, arrows after the items they join", async () => {
    const sizes: number[] = [];
    const orders: string[][] = [];
    const items = Array.from({ length: 3000 }, (_, n) => sticky(`s${n}`, "t"));
    const arrow: BoardItem = { ...sticky("arrow"), kind: "connector", from_id: "s0", to_id: "s1" };
    const { sync, state } = setup([...items, arrow], async (u) => (sizes.push(u.length), orders.push(u.map((x) => x.id as string)), ok(u.map((x) => x.id as string))));
    state.items = state.items.map((i) => ({ ...i, x: 10 }));
    sync.up = new Set(["arrow", ...state.items.map((i) => i.id)]);
    await sync.settle();
    expect(Math.max(...sizes)).toBeLessThanOrEqual(CHUNK);
    expect(sizes.length).toBe(Math.ceil(3001 / CHUNK));
    expect(orders.flat().at(-1)).toBe("arrow");
    expect(sync.dirty).toBe(false);
  });
  it("a failing chunk keeps it and the later ones for the next try", async () => {
    let n = 0;
    const items = Array.from({ length: 1200 }, (_, k) => sticky(`s${k}`));
    const { sync, state, events } = setup(items, async (u) => {
      if (n++ === 1) throw err(0, "Failed to fetch");
      return ok(u.map((x) => x.id as string));
    });
    state.items = state.items.map((i) => ({ ...i, x: 1 }));
    sync.up = new Set(items.map((i) => i.id));
    await sync.settle();
    expect(events.status).toHaveBeenLastCalledWith("error");
    expect(sync.up.size).toBe(700); // the first 500 are saved
  });
});

describe("two tabs", () => {
  it("N4: an item deleted elsewhere is reported with its local copy and is not re-sent", async () => {
    const { sync, state, events } = setup([sticky("a", "typed")], async () => ok([], { dropped: ["a"], gone: ["a"] }));
    state.items = [{ ...state.items[0]!, text: "typed more" }];
    sync.up.add("a");
    await sync.settle();
    expect(events.gone).toHaveBeenCalledWith([expect.objectContaining({ id: "a", text: "typed more" })]);
    expect(events.dropped).not.toHaveBeenCalled();
    expect(sync.baseOf("a")).toBeUndefined(); // restoring sends it whole, without a base
  });
  it("a merged result from the server replaces the base", async () => {
    const merged = sticky("a", "typed", { x: 300, style: { votes: 2 }, updated_at: "r5" });
    const { sync, state, events } = setup([sticky("a", "One")], async () => ok(["a"], { merged: [merged] }));
    state.items = [{ ...state.items[0]!, text: "typed" }];
    sync.up.add("a");
    await sync.settle();
    expect(events.merged).toHaveBeenCalledWith([merged]);
    expect(sync.baseOf("a")?.item.x).toBe(300);
  });
});

describe("the browser outbox", () => {
  const base = (i: BoardItem) => ({ rev: i.updated_at!, item: i });
  const box = (up: { item: BoardItem; base: ReturnType<typeof base> | null }[], del: { id: string; rev: string | null }[] = []) => ({ v: 2 as const, at: 1, up, del });

  it("N2: the unsaved edit is merged into a newer server copy instead of overwriting it", () => {
    const b = sticky("a", "start");
    const mine = { ...b, text: "v1 typed before closing" };
    const server = [sticky("a", "start", { x: 90, updated_at: "r7" })]; // moved elsewhere meanwhile
    const r = replayOutbox(server, box([{ item: mine, base: base(b) }]));
    expect(r.items[0]).toMatchObject({ text: "v1 typed before closing", x: 90 });
    expect([...r.up]).toEqual(["a"]);
    expect(r.changed).toBe(1);
  });
  it("N2: a newer text edit elsewhere wins and the outbox text is kept as a copy", () => {
    const b = sticky("a", "start");
    const mine = { ...b, text: "v1 old" };
    const server = [sticky("a", "v2 NEWER text", { updated_at: "r7" })];
    const r = replayOutbox(server, box([{ item: mine, base: base(b) }]));
    expect(r.items[0]!.text).toBe("v2 NEWER text");
    expect(r.conflicts).toEqual([{ mine, theirs: server[0], fields: ["text"] }]);
    expect(r.up.size).toBe(0);
  });
  it("N2: an item deleted elsewhere is not re-created", () => {
    const b = sticky("a", "start");
    const r = replayOutbox([sticky("other")], box([{ item: { ...b, text: "edit" }, base: base(b) }]));
    expect(r.items.map((i) => i.id)).toEqual(["other"]);
    expect(r.deletedElsewhere.map((i) => i.id)).toEqual(["a"]);
    expect(r.up.size).toBe(0);
  });
  it("N13: nothing is announced when the page's last save had already landed", () => {
    const b = sticky("a", "start");
    const mine = { ...b, text: "saved by keepalive" };
    const r = replayOutbox([sticky("a", "saved by keepalive", { updated_at: "r2" })], box([{ item: mine, base: base(b) }, { item: sticky("n", "new"), base: null }].slice(0, 1)));
    expect(r.changed).toBe(0);
    expect(r.up.size).toBe(0);
    const again = replayOutbox([sticky("n", "new", { updated_at: "r2" })], box([{ item: sticky("n", "new"), base: null }]));
    expect(again.changed).toBe(0);
  });
  it("a deletion made before closing is replayed only when nobody changed the item since", () => {
    const r1 = replayOutbox([sticky("a", "x", { updated_at: "r1" })], box([], [{ id: "a", rev: "r1" }]));
    expect(r1.items).toEqual([]);
    expect([...r1.del]).toEqual(["a"]);
    const r2 = replayOutbox([sticky("a", "edited elsewhere", { updated_at: "r9" })], box([], [{ id: "a", rev: "r1" }]));
    expect(r2.items.map((i) => i.id)).toEqual(["a"]);
    expect(r2.changed).toBe(0);
  });
  it("N3: BoardSync.outbox holds unsaved and in-flight items with their bases, and nothing is stored when all is saved", () => {
    const { sync, state } = setup([sticky("a", "one")], async () => ok(["a"]));
    state.items = [{ ...state.items[0]!, text: "two" }];
    sync.up.add("a");
    const ob = sync.outbox(state.items);
    expect(ob.up[0]!.base!.item.text).toBe("one");
    expect(ob.up[0]!.item.text).toBe("two");
    const mem = memStore();
    saveOutbox("b", ob, mem, "t1");
    expect(mem.store.size).toBe(1);
    saveOutbox("b", sync.outbox([]), mem, "t1"); // nothing left to keep: the key goes away
    expect(mem.store.size).toBe(0);
  });
  it("an outbox too big for storage never leaves an older one behind", () => {
    const mem = memStore();
    saveOutbox("b", box([{ item: sticky("a", "old"), base: null }]), mem, "t1");
    saveOutbox("b", box([{ item: sticky("a", "x".repeat(3_100_000)), base: null }]), mem, "t1");
    expect(mem.store.size).toBe(0);
  });
  it("an outbox in the old format (no bases) is ignored and removed", async () => {
    const mem = memStore();
    mem.setItem("ppos-board-outbox:b:t1", JSON.stringify({ up: [sticky("a")], del: [] }));
    expect(await claimOutboxes("b", "t1", { store: mem })).toEqual([]);
    expect(mem.store.size).toBe(0);
  });
});
