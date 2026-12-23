import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { lookOf, withLook } from "./boardLook";

const item = (kind: BoardItem["kind"], extra: Partial<BoardItem> = {}): BoardItem => ({ id: kind, kind, x: 0, y: 0, w: 200, h: 100, z: 1, text: "words", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const paste = (from: BoardItem, to: BoardItem) => ({ ...to, ...withLook(to, lookOf(from)!) });

describe("copy and paste the look", () => {
  const source = item("sticky", { color: "pink", style: { font: "serif", textColor: "red", size: "l", align: "right", votes: 3, group: "g1", pinned: true } });

  it("gives fill and text settings, never the words, size of the item, votes, pins or groups", () => {
    const to = item("shape", { text: "other", w: 90, style: { shape: "ellipse", votes: 1 } });
    const got = paste(source, to);
    expect(got).toMatchObject({ text: "other", w: 90, color: "pink" });
    expect(got.style).toEqual({ shape: "ellipse", votes: 1, font: "serif", textColor: "red", size: "l", align: "right", valign: "top" });
  });

  it("makes usual what the source left as usual, and keeps what the two see the same", () => {
    const got = paste(item("shape"), item("sticky", { color: "blue", style: { font: "mono", size: "xl" } }));
    expect(got.color).toBe("white");
    expect(got.style).toEqual({ align: "center", valign: "middle" });
  });

  it("keeps a text item's size under its own name", () => {
    expect(paste(source, item("text")).style.textSize).toBe("l");
    expect(paste(source, item("text")).color).toBeNull();
  });

  it("carries only the fill to a frame, and nothing to a card", () => {
    expect(withLook(item("frame"), lookOf(source)!)).toEqual({ color: "pink" });
    expect(withLook(item("card"), lookOf(source)!)).toEqual({});
    expect(lookOf(item("image"))).toBeNull();
  });

  it("carries the line between arrows and pen lines, and leaves the arrow's ends alone", () => {
    const a = item("connector", { style: { line: "dashed", stroke: 4, lineColor: "red", end: "none" } });
    expect(paste(a, item("connector", { style: { end: "arrow", route: "elbow" } })).style).toEqual({ end: "arrow", route: "elbow", line: "dashed", stroke: 4, lineColor: "red" });
    const pen = paste(a, item("drawing"));
    expect(pen.style.stroke).toBe(4);
    expect(pen.color).toMatch(/^#/);
    expect(paste(item("drawing", { color: "#112233", style: { stroke: 6 } }), a).style).toEqual({ line: "dashed", stroke: 6, lineColor: "#112233", end: "none" });
    expect(withLook(a, lookOf(source)!)).toEqual({});
  });
});
