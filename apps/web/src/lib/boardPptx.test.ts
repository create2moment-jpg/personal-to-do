import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { boardDeck, pathPoints } from "./boardPptx";

const item = (id: string, kind: BoardItem["kind"], x: number, more: Partial<BoardItem> = {}): BoardItem => ({ id, kind, x, y: 50, w: 100, h: 60, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...more });
const frame = (id: string, x: number, style: BoardItem["style"] = {}) => item(id, "frame", x, { y: 0, w: 400, h: 300, z: -1, style });
const arrow = (id: string, from: string, to: string, text = "", style: BoardItem["style"] = {}) => item(id, "connector", 0, { from_id: from, to_id: to, text, style });

describe("the PowerPoint deck", () => {
  const items = [frame("A", 0, { notes: "say" }), frame("B", 500, { skip: true }), frame("C", 1000, { slide: 1 }), item("one", "shape", 20), item("two", "sticky", 250), item("away", "shape", 450), item("three", "shape", 520), item("four", "shape", 1020), arrow("in", "one", "two", "then"), arrow("out", "two", "three")];

  it("has one slide per frame in the order of the list, without the skipped ones", () => {
    const deck = boardDeck(items, {}, "T");
    expect(deck.slides.map((s) => s.title)).toEqual(["C", "A"]);
    const a = deck.slides[1]!;
    expect(a.items.filter((e) => e.type === "shape").map((e) => (e.type === "shape" ? (e.id ?? "label") : ""))).toEqual(["one", "two", "label"]);
    expect(a.items.map((e) => e.type)).toEqual(["shape", "shape", "line", "shape"]); // the arrow's words lie on top
    expect(a.items[2]).toMatchObject({ arrow: true, from: "one", to: "two", end_arrow: true });
  });

  it("takes speaker notes only when asked", () => {
    expect(boardDeck(items, {}, "T").slides[1]!.notes).toBeUndefined();
    expect(boardDeck(items, {}, "T", true).slides[1]!.notes).toBe("say");
  });

  it("puts a board without frames on one slide", () => {
    const deck = boardDeck([item("one", "shape", 0), item("two", "shape", 300), arrow("x", "one", "two")], {}, "T");
    expect(deck.slides).toHaveLength(1);
    expect(deck.slides[0]!.box).toEqual({ x: 0, y: 50, w: 400, h: 60 });
    expect(deck.slides[0]!.items).toHaveLength(3);
  });

  it("says so when there is nothing to show", () => {
    expect(() => boardDeck([], {}, "T")).toThrow("empty");
    expect(() => boardDeck([frame("A", 0, { skip: true })], {}, "T")).toThrow("skipped");
  });

  it("reads corners and curves from an arrow's path", () => {
    expect(pathPoints("M0,0 L40,0 Q50,0 50,10 L50,90 Q50,100 60,100 L100,100")).toEqual([{ x: 0, y: 0 }, { x: 50, y: 0 }, { x: 50, y: 100 }, { x: 100, y: 100 }]);
    const curve = pathPoints("M0,0 C50,0 50,100 100,100");
    expect(curve.length).toBeGreaterThan(8);
    expect(curve[curve.length - 1]).toEqual({ x: 100, y: 100 });
  });
});
