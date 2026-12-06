import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { focusable, itemLabel, neighbour } from "./boardKeys";

const it1 = (id: string, x: number, y: number, extra: Partial<BoardItem> = {}): BoardItem => ({
  id, kind: "sticky", x, y, w: 100, h: 80, z: 0, text: id, color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra,
});

describe("board keyboard helpers", () => {
  const items = [it1("a", 0, 0), it1("b", 200, 0), it1("c", 0, 200), it1("d", 200, 200), { ...it1("arrow", 0, 0), kind: "connector" as const, from_id: "a", to_id: "b" }];
  it("lists boxes in reading order and skips arrows", () => {
    expect(focusable(items).map((i) => i.id)).toEqual(["a", "b", "c", "d"]);
  });
  it("moves to the nearest item in a direction", () => {
    expect(neighbour(items, "a", "right")?.id).toBe("b");
    expect(neighbour(items, "a", "down")?.id).toBe("c");
    expect(neighbour(items, "d", "left")?.id).toBe("c");
    expect(neighbour(items, "d", "up")?.id).toBe("b");
    expect(neighbour(items, "a", "left")).toBeNull();
    expect(neighbour(items, "a", "up")).toBeNull();
  });
  it("labels items with their kind and text", () => {
    expect(itemLabel(it1("a", 0, 0, { text: "Call the bank" }))).toBe("Sticky note: Call the bank");
    expect(itemLabel(it1("a", 0, 0, { text: "" }))).toBe("Sticky note: empty");
    expect(itemLabel(it1("a", 0, 0, { text: "x", style: { pinned: true } }))).toBe("Sticky note: x (pinned)");
  });
});
