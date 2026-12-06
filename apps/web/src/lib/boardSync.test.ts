import { describe, expect, it, vi } from "vitest";
import type { BoardItem } from "./board";
import { applyOutbox, BoardSync, patchOf, saveOutbox, takeOutbox, type ChangesResult, type SendError, type SyncEvents } from "./boardSync";

const sticky = (id: string, text = "", extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, z: 0, text, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, updated_at: "r1", ...extra,
});
const err = (status: number, message: string, conflicts?: SendError["conflicts"]): SendError => Object.assign(new Error(message), { status, conflicts });
const ok = (ids: string[], extra: Partial<ChangesResult> = {}): ChangesResult => ({ version: 2, revisions: Object.fromEntries(ids.map((i) => [i, "r2"])), dropped: [], rejected: [], ...extra });

function setup(items: BoardItem[], send: (u: Record<string, unknown>[], d: string[]) => Promise<ChangesResult>) {
  const state = { items };
  const events = { status: vi.fn(), conflict: vi.fn(), dropped: vi.fn(), rejected: vi.fn(), failed: vi.fn() } satisfies SyncEvents;
  const sync = new BoardSync(send, () => state.items, events);
  sync.reset(items, 1);
  return { sync, state, events };
}

describe("board save queue", () => {
  it("sends only the changed fields with the revision they were based on", () => {
    const base = sticky("a", "hello");
    const moved = { ...base, x: 40 };
    expect(patchOf(moved, { rev: "r1", item: base })).toEqual({ id: "a", base: "r1", x: 40 });
    expect(patchOf(sticky("new"), undefined)).toMatchObject({ id: "new", kind: "sticky", text: "" }); // a new item goes whole
    expect(patchOf(sticky("new"), undefined)).not.toHaveProperty("base");
  });

  it("a stale move after another tab edited the text sends no text", async () => {
    const sent: Record<string, unknown>[][] = [];
    const { sync, state } = setup([sticky("a", "One")], async (u) => (sent.push(u), ok(["a"])));
    state.items = [{ ...state.items[0]!, x: 90 }];
    sync.up.add("a");
    await sync.settle();
    expect(sent[0]).toEqual([{ id: "a", base: "r1", x: 90 }]);
  });

  it("on a 409 takes the other tab's copy of that item and still saves the rest", async () => {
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
    expect(events.conflict).toHaveBeenCalledWith([theirs]);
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

  it("a quick reload: the outbox puts unsaved edits back on top of the server copy", () => {
    const store = new Map<string, string>();
    const mem = { getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => void store.set(k, v), removeItem: (k: string) => void store.delete(k) };
    saveOutbox("b1", [sticky("new", "typed just now", { updated_at: undefined })], ["old"], mem);
    const box = takeOutbox("b1", mem)!;
    expect(takeOutbox("b1", mem)).toBeNull(); // taken once
    const merged = applyOutbox([sticky("old"), sticky("keep", "server")], box);
    expect(merged.map((i) => i.id).sort()).toEqual(["keep", "new"]);
  });
});
