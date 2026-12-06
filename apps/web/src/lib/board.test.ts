import { describe, expect, it } from "vitest";
import { align, distribute, place, tidy, type BoardItem } from "./board";

const box = (id: string, x: number, y: number, w = 100, h = 80, style: BoardItem["style"] = {}): BoardItem => ({
  id, kind: "sticky", x, y, w, h, z: 0, text: id, color: null, style, ref_type: null, ref_id: null, from_id: null, to_id: null,
});

describe("board layout", () => {
  const items = [box("a", 0, 0), box("b", 150, 40, 60, 40), box("c", 400, 10, 100, 120)];

  it("aligns edges and centres within the selection", () => {
    expect(align(items, "left").map((p) => p.x)).toEqual([0, 0, 0]);
    expect(align(items, "right").map((p) => p.x)).toEqual([400, 440, 400]);
    expect(align(items, "top").map((p) => p.y)).toEqual([0, 0, 0]);
    expect(align(items, "bottom").map((p) => p.y)).toEqual([50, 90, 10]);
    expect(align(items, "vcenter").map((p) => p.y)).toEqual([25, 45, 5]);
  });

  it("distributes with equal gaps, ends stay put", () => {
    const pos = distribute(items, "x");
    const placed = place(items, pos);
    const [a, b, c] = ["a", "b", "c"].map((id) => placed.find((i) => i.id === id)!);
    expect(a!.x).toBe(0);
    expect(c!.x).toBe(400);
    expect(b!.x - (a!.x + a!.w)).toBe(c!.x - (b!.x + b!.w)); // gap 120
    expect(distribute(items.slice(0, 2), "x")).toEqual([]);
  });

  it("tidies into a grid in reading order", () => {
    const many = [box("d", 300, 300), box("a", 0, 0), box("c", 500, 5), box("b", 200, 2)];
    const placed = place(many, tidy(many));
    const at = (id: string) => placed.find((i) => i.id === id)!;
    expect([at("a").x, at("a").y]).toEqual([0, 0]);
    expect([at("b").x, at("b").y]).toEqual([120, 0]);
    expect(at("c").y).toBe(100);
    expect(at("d").y).toBe(100);
  });

  it("never moves pinned items", () => {
    const withPin = [...items, box("p", 900, 900, 50, 50, { pinned: true })];
    for (const pos of [align(withPin, "left"), tidy(withPin), distribute(withPin, "y")]) expect(pos.some((p) => p.id === "p")).toBe(false);
  });
});
