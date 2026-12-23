import { describe, expect, it } from "vitest";
import { type BoardItem, toSvg } from "./board";
import { pictureOf } from "./boardPicture";

const item = (id: string, kind: BoardItem["kind"], x: number, y: number, w = 100, h = 60, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind, x, y, w, h, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const board = [
  item("f", "frame", 0, 0, 500, 300),
  item("a", "sticky", 20, 20),
  item("b", "shape", 200, 20),
  item("out", "sticky", 900, 900),
  item("ab", "connector", 0, 0, 0, 0, { from_id: "a", to_id: "b" }),
  item("c", "comment", 20, 20, 0, 0, { to_id: "a" }),
];
const ids = (p: ReturnType<typeof pictureOf>) => p!.items.map((i) => i.id).sort();

describe("pictureOf", () => {
  it("is nothing with nothing chosen, or only comments", () => {
    expect(pictureOf(board, new Set())).toBeNull();
    expect(pictureOf(board, new Set(["c"]))).toBeNull();
  });
  it("takes a frame's area, edge to edge", () => {
    const p = pictureOf(board, new Set(["f"]))!;
    expect(p.box).toEqual({ x: 0, y: 0, w: 500, h: 300 });
    expect(ids(p)).not.toContain("c");
    expect(toSvg(p.items, {}, "t", { box: p.box })).toContain('viewBox="0 0 500 300"');
  });
  it("takes the selection with the arrows between", () => {
    const p = pictureOf(board, new Set(["a", "b"]))!;
    expect(p.box).toBeUndefined();
    expect(ids(p)).toEqual(["a", "ab", "b"]);
  });
  it("takes what is in a chosen frame when more is chosen", () => {
    expect(ids(pictureOf(board, new Set(["f", "out"])))).toEqual(["a", "ab", "b", "f", "out"]);
  });
  it("keeps a lone arrow where it lies", () => {
    const [c] = pictureOf(board, new Set(["ab"]))!.items;
    expect(c!.from_id).toBeNull();
    expect(toSvg([c!], {}, "t")).toMatch(/marker-end/);
  });
  it("draws on the background that was asked for", () => {
    expect(toSvg(board, {}, "t", { background: "#f7f7f5" })).toContain('fill="#f7f7f5"/>');
    expect(toSvg(board, {}, "t")).toContain('fill="#ffffff"/>');
  });
});
