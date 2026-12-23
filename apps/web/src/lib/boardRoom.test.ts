import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { loosePoint, looseEnd } from "./boardArrows";
import { makeRoom } from "./boardRoom";

const item = (id: string, kind: BoardItem["kind"], x: number, y: number, w = 100, h = 60, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind, x, y, w, h, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const by = (items: BoardItem[]) => Object.fromEntries(items.map((i) => [i.id, i]));

describe("make room", () => {
  const board = [
    item("left", "sticky", 0, 0),
    item("right", "sticky", 300, 0),
    item("across", "sticky", 180, 100), // middle at 230
    item("cut", "frame", 100, 200, 300, 100),
    item("far", "frame", 500, 200, 300, 100),
    item("held", "sticky", 600, 0, 100, 60, { style: { pinned: true } }),
    item("free", "comment", 700, 0, 0, 0),
    item("tied", "comment", 700, 0, 0, 0, { to_id: "right" }),
  ];

  it("moves what is past the line, grows a frame the line cuts, and leaves pinned items", () => {
    const got = by(makeRoom(board, "x", 200, 50));
    expect([got.left!.x, got.right!.x, got.across!.x, got.held!.x]).toEqual([0, 350, 230, 600]);
    expect(got.cut).toMatchObject({ x: 100, w: 350 });
    expect(got.far).toMatchObject({ x: 550, w: 300 });
    expect([got.free!.x, got.tied!.x]).toEqual([750, 700]);
  });

  it("works downwards too", () => {
    const got = by(makeRoom(board, "y", 90, 40));
    expect([got.right!.y, got.across!.y]).toEqual([0, 140]);
    expect(got.cut).toMatchObject({ y: 240, h: 100 });
  });

  it("moves only the loose end that is past the line", () => {
    const a = item("a", "connector", 0, 0, 0, 0, { style: { fromAt: looseEnd({ x: 0, y: 0 }, { x: 50, y: 10 }), toAt: looseEnd({ x: 0, y: 0 }, { x: 400, y: 10 }) } });
    const [got] = makeRoom([a], "x", 200, 100);
    expect(loosePoint(got!, "from")).toEqual({ x: 50, y: 10 });
    expect(loosePoint(got!, "to")).toEqual({ x: 500, y: 10 });
  });

  it("never takes room away", () => {
    expect(makeRoom(board, "x", 200, -40)).toBe(board);
  });
});
