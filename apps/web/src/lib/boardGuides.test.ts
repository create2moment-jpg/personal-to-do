import { describe, expect, it } from "vitest";
import { type BoardItem, type Box } from "./board";
import { copyItems, withArrowsBetween } from "./boardCopy";
import { guidesFor, resizeBox, snapMove } from "./boardGuides";

const b = (x: number, y: number, w = 100, h = 60): Box => ({ x, y, w, h });
const on = (others: Box[]) => ({ others, near: 6, on: true });

describe("moving and resizing by hand", () => {
  it("lines up with another item when near, else falls on the grid", () => {
    const r = snapMove(b(207, 304), on([b(203, 0)]));
    expect([207 + r.dx, 304 + r.dy]).toEqual([203, 300]);
    expect(r.guides.lines).toContainEqual({ x1: 203, y1: 0, x2: 203, y2: 360 });
    expect(snapMove(b(217, 304), on([b(203, 0)]))).toMatchObject({ dx: 3, dy: -4 });
    // middles, of items that are not the same size
    expect(snapMove(b(148, 304, 40), on([b(120, 0)])).dx).toBe(2);
  });
  it("finds equal gaps: between two items, and in a row", () => {
    const row = [b(0, 0), b(400, 5)];
    const between = snapMove(b(203, 2, 104), on(row));
    expect(203 + between.dx).toBe(198);
    expect(between.guides.gaps).toHaveLength(2);
    const next = snapMove(b(287, 2), on([b(0, 0), b(143, 0)]));
    expect(287 + next.dx).toBe(286);
    expect(next.guides.gaps.map((g) => g.x2 - g.x1)).toEqual([43, 43]);
  });
  it("pulls nothing when snapping is off, but still shows what is in line", () => {
    const r = snapMove(b(203, 101), { ...on([b(203, 0), b(0, 98)]), on: false });
    expect([r.dx, r.dy]).toEqual([0, 0]);
    expect(r.guides.lines.length).toBe(2);
    expect(guidesFor(b(3, 300), [b(0, 0)])).toEqual({ lines: [], gaps: [] });
  });
  it("resizes from every handle; the opposite side stays", () => {
    const o = b(100, 100, 200, 100);
    const free = { others: [], near: 6, on: false };
    const at = (h: Parameters<typeof resizeBox>[1], keep = false) => Object.values(resizeBox(o, h, 20, 10, free, keep).box);
    expect(at("e")).toEqual([100, 100, 220, 100]);
    expect(at("w")).toEqual([120, 100, 180, 100]);
    expect(at("n")).toEqual([100, 110, 200, 90]);
    expect(at("s")).toEqual([100, 100, 200, 110]);
    expect(at("nw")).toEqual([120, 110, 180, 90]);
    expect(at("ne")).toEqual([100, 110, 220, 90]);
    expect(at("sw")).toEqual([120, 100, 180, 110]);
    expect(at("se", true)).toEqual([100, 100, 220, 110]);
    expect(resizeBox(o, "nw", 900, 900, free).box).toEqual({ x: 260, y: 170, w: 40, h: 30 }); // never inside out
    expect(resizeBox(o, "e", 57, 0, on([b(353, 0)])).box.w).toBe(253); // up to the next item's edge
  });
  it("copies items with the arrows between them, under new ids", () => {
    const it0 = (id: string, x: number, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x, y: 0, w: 100, h: 60, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
    const all = [it0("a", 0), it0("b", 300), it0("c", 600), it0("l", 0, { kind: "connector", w: 0, h: 0, from_id: "a", to_id: "b" }), it0("m", 0, { kind: "connector", w: 0, h: 0, from_id: "b", to_id: "c" })];
    const made = copyItems(withArrowsBetween(all.slice(0, 2), all), all, 30, 5);
    expect(made.items.map((i) => [i.kind, i.x, i.y, i.text])).toEqual([["sticky", 30, 5, "a"], ["sticky", 330, 5, "b"], ["connector", 30, 5, "l"]]);
    expect([made.items[2]!.from_id, made.items[2]!.to_id]).toEqual([made.items[0]!.id, made.items[1]!.id]);
    expect(new Set([...all, ...made.items].map((i) => i.id)).size).toBe(8);
  });
});
