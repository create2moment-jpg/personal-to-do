import { describe, expect, it } from "vitest";
import { blackRect, plan, rectOf, usedByWords } from "./markup";

describe("markup", () => {
  it("cuts whole pixels, inside the picture", () => {
    expect(plan(400, 300, { x: -5.4, y: 10.6, w: 900, h: 100.2 })).toMatchObject({ sx: 0, sy: 11, sw: 400, sh: 100, w: 400, h: 100, scale: 1 });
  });
  it("makes a very large picture smaller", () => {
    expect(plan(16000, 400, null)).toMatchObject({ w: 8000, h: 200, scale: 0.5 });
  });
  it("never blacks out less than was drawn, and more where neighbours blend", () => {
    expect(blackRect({ x: 10.6, y: 10.2, w: 5, h: 5 }, 0, 0, 1)).toEqual({ x: 10, y: 10, w: 6, h: 6 });
    expect(blackRect({ x: 20, y: 20, w: 10, h: 10 }, 10, 10, 0.5)).toEqual({ x: 3, y: 3, w: 9, h: 9 });
  });
  it("takes a rectangle from any two corners, and says who uses a picture", () => {
    expect(rectOf({ x: 9, y: 2 }, { x: 4, y: 8 })).toEqual({ x: 4, y: 2, w: 5, h: 6 });
    expect(usedByWords(["another board", "this board"])).toBe("another board; this board still shows it");
  });
});
