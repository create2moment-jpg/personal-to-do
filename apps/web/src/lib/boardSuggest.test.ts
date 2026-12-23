import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { applyStep, diffStep } from "./boardHistory";
import { applyChanges, canTidy, suggest, tidyDrawing } from "./boardSuggest";

const box = (id: string, x: number, y: number, w = 160, h = 90, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x, y, w, h, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const at = (items: BoardItem[], id: string) => items.find((i) => i.id === id)!;
const ask = (items: BoardItem[], ...touched: string[]) => suggest(items, new Set(touched));
const pin = { style: { pinned: true } };

describe("suggestions", () => {
  it("offers to line up what is nearly in a row, moving the one that was just put there", () => {
    const items = [box("a", 0, 0), box("b", 240, 0), box("c", 480, 14)];
    const s = ask(items, "c")!;
    expect([s.kind, s.text]).toEqual(["align", "Line up these 3"]);
    expect([...s.changes]).toEqual([["c", { x: 480, y: 0 }]]);
  });
  it("does the same for a column, and says nothing when they are in line or far off", () => {
    expect([...ask([box("a", 0, 0), box("b", 10, 200)], "b")!.changes]).toEqual([["b", { x: 0, y: 200 }]]);
    expect(ask([box("a", 0, 0), box("b", 240, 0)], "b")).toBeNull();
    expect(ask([box("a", 0, 0), box("b", 240, 40)], "b")).toBeNull();
    expect(ask([box("a", 0, 0), box("b", 900, 8)], "b")).toBeNull(); // not neighbours
    expect(ask([box("a", 0, 0, 160), box("b", 0, 200, 240)], "b")).toBeNull(); // left edges are in line already
  });
  it("offers equal gaps", () => {
    const s = ask([box("a", 0, 0), box("b", 200, 0), box("c", 412, 0)], "c")!;
    expect([s.kind, s.text]).toEqual(["gaps", "Space these 3 evenly"]);
    expect([...s.changes]).toEqual([["c", { x: 400, y: 0 }]]);
  });
  it("offers the same size, around the same middle", () => {
    const s = ask([box("a", 0, 0), box("b", 400, 200, 170, 96)], "b")!;
    expect([s.kind, s.text]).toEqual(["size", "Make these 2 the same size"]);
    expect([...s.changes]).toEqual([["b", { x: 405, y: 203, w: 160, h: 90 }]]);
  });
  it("never moves a pinned item and suggests nothing that would need it", () => {
    expect([...ask([box("a", 0, 0), box("b", 240, 12, 160, 90, pin)], "a")!.changes]).toEqual([["a", { x: 0, y: 12 }]]);
    expect(ask([box("a", 0, 0, 160, 90, pin), box("b", 240, 12, 160, 90, pin)], "b")).toBeNull();
  });
  it("moves a group as a whole", () => {
    const g = { style: { group: "g1" } };
    const s = ask([box("a", 0, 0), box("b", 240, 12, 100, 40, g), box("c", 240, 62, 100, 40, g)], "b", "c")!;
    expect([...s.changes]).toEqual([["b", { x: 240, y: 0 }], ["c", { x: 240, y: 50 }]]);
  });
  it("does not push one item onto another, and keeps to one frame", () => {
    expect(ask([box("a", 0, 0), box("b", 240, 20), box("x", 240, -80)], "b")).toBeNull();
    const frame = box("f", -20, -20, 220, 200, { kind: "frame" });
    expect(ask([frame, box("a", 0, 0), box("b", 240, 12)], "b")).toBeNull();
  });
  it("does not come back for the same places once turned down", () => {
    const items = [box("a", 0, 0), box("b", 240, 14)];
    const s = ask(items, "b")!;
    expect(suggest(items, new Set(["b"]), new Set([s.key]))).toBeNull();
    expect(suggest([items[0]!, box("b", 240, 18)], new Set(["b"]), new Set([s.key]))).not.toBeNull();
  });
});

describe("tidy drawing", () => {
  it("makes sizes, rows, gaps and arrows right in one go", () => {
    const c: BoardItem = { ...box("c1", 0, 0, 0, 0), kind: "connector", text: "", from_id: "a", to_id: "b", style: { end: "arrow" } };
    const items = [box("a", 0, 4), box("b", 210, -3, 166, 96), box("d", 446, 2), c];
    const next = tidyDrawing(items, new Set(["a", "b", "d"]))!;
    const boxes = next.slice(0, 3);
    expect(new Set(boxes.map((i) => i.y + i.h / 2)).size).toBe(1);
    expect(new Set(boxes.map((i) => `${i.w}x${i.h}`)).size).toBe(1);
    expect(at(next, "b").x - (at(next, "a").x + 160)).toBeCloseTo(at(next, "d").x - (at(next, "b").x + 160), 1);
    expect(at(next, "c1").style.fit).toBe(1);
    expect(tidyDrawing(next, new Set(["a", "b", "d"]))).toBeNull();
  });
  it("on any board: pinned stay, groups move as one, what was not chosen stays, again does nothing, undo is exact", () => {
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    let changed = 0;
    for (let round = 0; round < 150; round++) {
      // rough grids, as drawn by hand, with some pinned and grouped ones
      const items = Array.from({ length: 4 + rnd(12) }, (_, n) => box(`b${n}`, (n % 4) * 230 + rnd(30), Math.floor(n / 4) * 160 + rnd(30), 150 + rnd(3) * 8, 90 + rnd(3) * 6, rnd(8) === 0 ? pin : n % 7 > 4 ? { style: { group: `g${Math.floor(n / 7)}` } } : {}));
      const chosen = new Set(items.filter(() => rnd(5) > 0).map((i) => i.id));
      const next = tidyDrawing(items, chosen);
      if (!next) continue;
      changed++;
      expect(tidyDrawing(next, chosen)).toBeNull();
      const groups = new Set(items.filter((i) => chosen.has(i.id)).map((i) => i.style.group).filter(Boolean));
      for (const [n, i] of items.entries()) {
        const j = next[n]!;
        expect([j.id, j.text]).toEqual([i.id, i.text]);
        if (i.style.pinned || (!chosen.has(i.id) && !groups.has(i.style.group))) expect(j).toBe(i);
      }
      for (const g of new Set(items.map((i) => i.style.group).filter(Boolean))) {
        const moves = items.flatMap((i, n) => (i.style.group === g ? [`${(next[n]!.x - i.x).toFixed(0)},${(next[n]!.y - i.y).toFixed(0)}`] : []));
        expect(new Set(moves).size).toBe(1);
      }
      expect(applyStep(next, diffStep(items, next)!, "undo").items).toEqual(items);
    }
    expect(changed).toBeGreaterThan(80);
  });
  it("suggestions, applied one after another, come to an end", () => {
    let seed = 5;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 150; round++) {
      let items = Array.from({ length: 2 + rnd(9) }, (_, n) => box(`b${n}`, (n % 3) * 220 + rnd(30), Math.floor(n / 3) * 150 + rnd(30), 160 + rnd(20), 90 + rnd(20), rnd(6) === 0 ? pin : {}));
      const touched = new Set([`b${rnd(items.length)}`]);
      let n = 0;
      for (let s = suggest(items, touched); s && n < 12; s = suggest(items, touched), n++) {
        const next = applyChanges(items, s.changes);
        for (const [k, i] of items.entries()) if (i.style.pinned) expect(next[k]).toBe(i);
        items = next;
      }
      expect(n).toBeLessThan(12);
    }
  });
  it("knows whether there is anything to tidy", () => {
    expect(canTidy([box("a", 0, 0)], new Set(["a"]))).toBe(false);
    expect(canTidy([box("a", 0, 0), box("b", 1, 1)], new Set(["a", "b"]))).toBe(true);
  });
});
