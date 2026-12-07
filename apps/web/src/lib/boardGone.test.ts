import { describe, expect, it } from "vitest";
import { addGone, clearGone, loadGone } from "./boardGone";
import type { BoardItem } from "./board";

const mem = (): Storage => {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
};
const item = (id: string, text: string) => ({ id, kind: "sticky", text }) as unknown as BoardItem;

describe("items deleted elsewhere but edited here", () => {
  it("are kept per board until restored or discarded, newest copy wins", () => {
    const s = mem();
    addGone("b1", [item("a", "one [x]")], 1000, s);
    addGone("b1", [item("a", "one [x] [y]"), item("c", "two")], 2000, s);
    expect(loadGone("b1", 3000, s).map((i) => i.text)).toEqual(["one [x] [y]", "two"]);
    expect(loadGone("b2", 3000, s)).toEqual([]);
    clearGone("b1", ["a"], s);
    expect(loadGone("b1", 3000, s).map((i) => i.id)).toEqual(["c"]);
    clearGone("b1", undefined, s);
    expect(loadGone("b1", 3000, s)).toEqual([]);
  });
  it("expire after a month and survive a broken store", () => {
    const s = mem();
    addGone("b1", [item("a", "old")], 1000, s);
    expect(loadGone("b1", 1000 + 31 * 24 * 3600 * 1000, s)).toEqual([]);
    s.setItem("ppos-board-gone:b1", "{not json");
    expect(loadGone("b1", 1, s)).toEqual([]);
  });
});
