import { describe, expect, it } from "vitest";
import { type BoardItem, slides } from "./board";
import { joinEdits, movedTo, nextShown, slideNumbers, withOrder } from "./slideOrder";

const frame = (id: string, x: number, style: Record<string, unknown> = {}): BoardItem => ({ id, kind: "frame", x, y: 0, w: 100, h: 80, z: 0, text: id, color: null, style, ref_type: null, ref_id: null, from_id: null, to_id: null });
const ids = (items: BoardItem[]) => slides(items).map((s) => s.id);

describe("the order of the slides", () => {
  it("is the reading order while nobody has set one", () => {
    expect(ids([frame("c", 400), frame("a", 0), frame("b", 200)])).toEqual(["a", "b", "c"]);
  });
  it("is the order set by hand, written to the frames", () => {
    const items = [frame("a", 0), frame("b", 200), frame("c", 400)];
    const next = withOrder(items, movedTo(ids(items) as string[], "c", 0));
    expect(ids(next)).toEqual(["c", "a", "b"]);
    expect(next.map((i) => i.style.slide)).toEqual([2, 3, 1]);
    expect(withOrder(next, ["c", "a", "b"])).toEqual(next);
    expect(withOrder(next, ["c", "a", "b"])[0]).toBe(next[0]);
  });
  it("puts a frame drawn since at the end, and a copy after its original", () => {
    const items = [frame("a", 0, { slide: 2 }), frame("b", 200, { slide: 1 }), frame("new", -300), frame("copy", 30, { slide: 2 })];
    expect(ids(items)).toEqual(["b", "a", "copy", "new"]);
  });
  it("moves one before another or after the last", () => {
    expect(movedTo(["a", "b", "c"], "a", 3)).toEqual(["b", "c", "a"]);
    expect(movedTo(["a", "b", "c"], "a", 2)).toEqual(["b", "a", "c"]);
    expect(movedTo(["a", "b", "c"], "b", 1)).toEqual(["a", "b", "c"]);
    expect(movedTo(["a", "b"], "x", 0)).toEqual(["a", "b"]);
  });
  it("counts only the slides that are shown", () => {
    const skip = slides([frame("a", 0), frame("b", 200, { skip: true }), frame("c", 400)]).map((s) => s.skip);
    expect(skip).toEqual([false, true, false]);
    expect(slideNumbers(skip)).toEqual([1, null, 2]);
    expect(nextShown(skip, 0, 1)).toBe(2);
    expect(nextShown(skip, 2, -1)).toBe(0);
    expect(nextShown(skip, -1, 1)).toBe(0);
    expect(nextShown(skip, 2, 1)).toBeNull();
  });
});

describe("text typed in the slide list", () => {
  it("keeps both sides when another window saved meanwhile", () => {
    expect(joinEdits("a", "a", "b", " / ")).toBe("b");
    expect(joinEdits("a", "c", "a", " / ")).toBe("c");
    expect(joinEdits("a", "c", "b", " / ")).toBe("c / b");
    expect(joinEdits("a", "c", "", " / ")).toBe("c");
    expect(joinEdits("a", "a", "", " / ")).toBe("");
    expect(joinEdits("a", "", "b", " / ")).toBe("b");
  });
});
