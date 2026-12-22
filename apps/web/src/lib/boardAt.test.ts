import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { parseBoardArg, viewAt } from "./boardAt";

const item = (id: string, over: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x: 0, y: 0, w: 100, h: 100, z: 0, text: "", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...over });
const screen = { w: 1000, h: 800 };

describe("links to a board item", () => {
  it("reads the board and the item", () => {
    expect(parseBoardArg("b1~i2")).toEqual({ boardId: "b1", itemId: "i2" });
    expect(parseBoardArg("b1")).toEqual({ boardId: "b1", itemId: undefined });
    expect(parseBoardArg(undefined)).toEqual({ boardId: undefined, itemId: undefined });
  });
  it("puts the item in the middle", () => {
    expect(viewAt([item("a", { x: 2000, y: 1000 })], "a", screen)).toEqual({ x: 500 - 2050, y: 400 - 1050, zoom: 1 });
  });
  it("shows all of a large frame", () => {
    const v = viewAt([item("f", { kind: "frame", w: 4000, h: 1000 })], "f", screen)!;
    expect(4000 * v.zoom).toBeLessThanOrEqual(screen.w);
  });
  it("finds the middle of an arrow, and says when the item is gone", () => {
    const items = [item("a"), item("b", { x: 1000 }), item("c", { kind: "connector", from_id: "a", to_id: "b", w: 0, h: 0 })];
    expect(viewAt(items, "c", screen)).toEqual({ x: 500 - 550, y: 400 - 50, zoom: 1 });
    expect(viewAt(items, "zzz", screen)).toBeNull();
  });
});
