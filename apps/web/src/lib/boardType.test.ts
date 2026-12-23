import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { changeType, typeOf } from "./boardType";
import { growToFit } from "./boardText";

const item = (kind: BoardItem["kind"], extra: Partial<BoardItem> = {}): BoardItem => ({ id: "i", kind, x: 10, y: 20, w: 160, h: 90, z: 3, text: "**Bold** words", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });

describe("changing the type", () => {
  it("is the same item with the same words and everything that belongs to it", () => {
    const from = item("sticky", { color: "green", style: { votes: 2, group: "g", align: "right", pinned: true } });
    const got = changeType(from, "diamond");
    expect(got).toMatchObject({ id: "i", x: 10, y: 20, w: 160, z: 3, text: from.text, kind: "shape", color: "green" });
    expect(got.style).toEqual({ votes: 2, group: "g", align: "right", pinned: true, shape: "diamond" });
    expect(typeOf(got)).toBe("diamond");
    expect(changeType(got, "sticky").style).toEqual(from.style);
  });
  it("keeps the yellow a sticky showed", () => {
    expect(changeType(item("sticky"), "rect").color).toBe("yellow");
  });
  it("keeps the text size under the name each kind uses", () => {
    const text = changeType(item("sticky", { style: { size: "l" } }), "text");
    expect(text.style).toEqual({ textSize: "l" });
    expect(changeType(text, "ellipse").style).toEqual({ size: "l", shape: "ellipse" });
  });
  it("grows when the words would be cut off, and only then", () => {
    const long = item("sticky", { text: "A long line of words that has to wrap many times over. ".repeat(3), h: 120 });
    const got = changeType(long, "diamond");
    expect(got.h).toBeGreaterThan(120);
    expect(got.w).toBe(160);
    expect(growToFit(got)).toBeNull();
    expect(changeType(item("sticky", { text: "ok", h: 120 }), "rect").h).toBe(120);
  });
  it("leaves other kinds and the same type alone", () => {
    const frame = item("frame");
    expect(changeType(frame, "text")).toBe(frame);
    const s = item("sticky");
    expect(changeType(s, "sticky")).toBe(s);
  });
});
