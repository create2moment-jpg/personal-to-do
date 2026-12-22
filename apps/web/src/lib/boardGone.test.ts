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
  it("never expire and survive a broken store", () => {
    const s = mem();
    addGone("b1", [item("a", "old")], 1000, s);
    expect(loadGone("b1", 1000 + 400 * 24 * 3600 * 1000, s).map((i) => i.id)).toEqual(["a"]);
    s.setItem("ppos-board-gone:b1", "{not json");
    expect(loadGone("b1", 1, s)).toEqual([]);
  });
});

describe("the stash is never removed by age or because a board is gone", () => {
  const store = (limit = Infinity): Storage => {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => { if (v.length > limit) throw new Error("quota"); m.set(k, v); }, removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (n) => [...m.keys()][n] ?? null, get length() { return m.size; } } as Storage;
  };
  it("keeps entries for years and more than 50 of them", () => {
    const s = store();
    const many = Array.from({ length: 80 }, (_, n) => item(`i${n}`, "x"));
    expect(addGone("b", many, 1000, s)).toBe(true);
    expect(loadGone("b", 1000 + 5 * 365 * 24 * 3600 * 1000, s)).toHaveLength(80);
  });
  it("reports a full storage instead of dropping older entries", () => {
    const s = store(400);
    expect(addGone("b", [item("a", "first")], 1, s)).toBe(true);
    expect(addGone("b", [item("c", "y".repeat(500))], 2, s)).toBe(false);
    expect(loadGone("b", 3, s).map((i) => i.id)).toEqual(["a"]);
  });
  it("is cleared only on request", () => {
    const s = store();
    addGone("b", [item("a", "x")], 1, s);
    clearGone("b", ["a"], s);
    expect(loadGone("b", 2, s)).toEqual([]);
  });
});
