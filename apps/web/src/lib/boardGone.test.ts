import { describe, expect, it } from "vitest";
import { addGone, clearGone, loadGone, markBoardOpen, sweepGone, sweepGoneConfirmed } from "./boardGone";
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

describe("stash housekeeping", () => {
  const full = (): Storage => {
    const m = new Map<string, string>();
    return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: (n) => [...m.keys()][n] ?? null, get length() { return m.size; } } as Storage;
  };
  it("removes the stash of boards that are gone and entries older than 30 days, and nothing else", () => {
    const s = full();
    const day = 24 * 3600 * 1000;
    addGone("live", [item("a", "x")], 1000, s);
    addGone("deleted", [item("b", "y")], 1000, s);
    addGone("old", [item("c", "z")], 1000, s);
    s.setItem("other", "keep");
    expect(sweepGone(new Set(["live", "old"]), 1000 + 31 * day, s)).toBe(3);
    expect(loadGone("deleted", 1000, s)).toEqual([]);
    expect(s.getItem("ppos-board-gone:deleted")).toBeNull();
    expect(s.getItem("ppos-board-gone:old")).toBeNull();
    expect(s.getItem("other")).toBe("keep");
    addGone("live", [item("a", "x")], 5000, s);
    expect(sweepGone(new Set(["live"]), 6000, s)).toBe(0);
    expect(loadGone("live", 6000, s).map((i) => i.id)).toEqual(["a"]);
  });

  it("NB8-1: a board missing from the list is swept only when it answers 404, never when open, and never on doubt", async () => {
    const s = full();
    addGone("cached-miss", [item("a", "x")], Date.now(), s); // a board made elsewhere that a cached list lacks
    addGone("really-gone", [item("b", "y")], Date.now(), s);
    addGone("flaky", [item("c", "z")], Date.now(), s);
    addGone("just-left", [item("d", "w")], Date.now(), s);
    markBoardOpen("just-left");
    const probe = async (id: string) => {
      if (id === "flaky") throw new Error("offline");
      return id === "really-gone";
    };
    await sweepGoneConfirmed(new Set(["listed"]), async (id) => (id === "cached-miss" ? false : probe(id)), [], s);
    expect(s.getItem("ppos-board-gone:cached-miss")).not.toBeNull(); // the server still has it
    expect(s.getItem("ppos-board-gone:flaky")).not.toBeNull(); // could not tell
    expect(s.getItem("ppos-board-gone:just-left")).not.toBeNull(); // this page had it open
    expect(s.getItem("ppos-board-gone:really-gone")).toBeNull();
  });
});
