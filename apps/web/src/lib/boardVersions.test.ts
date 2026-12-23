import { describe, expect, it, vi } from "vitest";
import type { BoardItem } from "./board";
import { applyStep, diffStep } from "./boardHistory";
import { BoardSync, type SyncEvents } from "./boardSync";
import { backTo, type Keep, saysBack, titleOf } from "./boardVersions";

const sticky = (id: string, text = "", extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky", x: 0, y: 0, w: 100, h: 80, z: 0, text, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra,
});

describe("bringing back a version", () => {
  const now = [sticky("a", "same", { updated_at: "r1", style: { bold: true, pinned: undefined } as BoardItem["style"] }), sticky("b", "newer words", { updated_at: "r2" }), sticky("d", "added since", { updated_at: "r3" })];
  const was = [sticky("a", "same", { style: { bold: true } as BoardItem["style"] }), sticky("b", "older words"), sticky("c", "deleted since")];

  it("changes only what is different, and says it before", () => {
    const d = backTo(now, was);
    expect(d.items[0]).toBe(now[0]); // not touched: nothing to save
    expect(d.items.map((i) => i.text)).toEqual(["same", "older words", "deleted since"]);
    expect(saysBack(d)).toBe("If you bring it back: 1 item comes back, 1 item changes and 1 newer item goes.");
    expect(saysBack(backTo(now, now))).toBe("The board is like this now.");
  });

  it("is one step, and undoing it gives the board as it was", () => {
    const next = backTo(now, was).items;
    const back = applyStep(next, diffStep(now, next)!, "undo");
    expect(back.skipped).toBe(0);
    const plain = (list: BoardItem[]) => Object.fromEntries(list.map((i) => [i.id, i.text]));
    expect(plain(back.items)).toEqual(plain(now));
  });

  it("is called by its name, or by why it was kept", () => {
    expect(titleOf({ name: "Workshop", reason: "named" })).toBe("Workshop");
    expect(titleOf({ name: "", reason: "tidy" })).toBe("Before tidying");
    expect(titleOf({ name: "", reason: "from a later release" })).toBe("Kept by the app");
  });
});

describe("what a save is for", () => {
  const events = () => ({ status: vi.fn(), conflict: vi.fn(), merged: vi.fn(), kept: vi.fn(), dropped: vi.fn(), gone: vi.fn(), rejected: vi.fn(), failed: vi.fn() }) satisfies SyncEvents;
  const ok = (u: Record<string, unknown>[]) => ({ version: 2, revisions: Object.fromEntries(u.map((x) => [x.id as string, "r2"])), dropped: [], rejected: [] });

  it("goes with the first request of the next save only, and again when that failed", async () => {
    const seen: (Keep | undefined)[] = [];
    let down = true;
    const items = Array.from({ length: 700 }, (_, n) => sticky(`s${n}`)); // two requests
    const sync = new BoardSync(async (u, _d, _b, keep) => {
      seen.push(keep);
      if (down) throw Object.assign(new Error("offline"), { status: 0 });
      return ok(u);
    }, () => items, events());
    sync.keep = "tidy";
    for (const i of items) sync.up.add(i.id);
    await sync.settle();
    down = false;
    await sync.settle();
    sync.up.add("s1");
    await sync.settle();
    expect(seen).toEqual(["tidy", "tidy", undefined, undefined]);
  });

  it("is forgotten when there was nothing to save", async () => {
    const seen: (Keep | undefined)[] = [];
    const items = [sticky("a")];
    const sync = new BoardSync(async (u, _d, _b, keep) => (seen.push(keep), ok(u)), () => items, events());
    sync.keep = "draw";
    await sync.settle();
    sync.up.add("a");
    await sync.settle();
    expect(seen).toEqual([undefined]);
  });
});
