import { describe, expect, it } from "vitest";
import { align, distribute, findItems, fitBox, place, slides, tidy, toSvg, union, visibleBox, type BoardItem } from "./board";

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

describe("find, slides, fit (B-046, B-047)", () => {
  const mk = (id: string, kind: BoardItem["kind"], x: number, y: number, w: number, h: number, text = ""): BoardItem =>
    ({ id, kind, x, y, w, h, z: 0, text, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }) as BoardItem;

  it("finds text and live card titles in reading order", () => {
    const items = [mk("b", "sticky", 300, 0, 100, 100, "Budget risk"), mk("a", "sticky", 0, 0, 100, 100, "risk register"), mk("c", "card", 0, 200, 100, 100), mk("d", "sticky", 0, 400, 100, 100, "other")];
    items[2]!.ref_type = "task";
    items[2]!.ref_id = "t1";
    const refs = { "task:t1": { title: "Review RISK log" } };
    expect(findItems(items, refs, " Risk ").map((i) => i.id)).toEqual(["a", "b", "c"]);
    expect(findItems(items, refs, "")).toEqual([]);
  });

  it("orders frames as slides by rows, then left to right", () => {
    const items = [mk("f3", "frame", 0, 520, 400, 300, "Three"), mk("f2", "frame", 450, 20, 400, 300, "Two"), mk("f1", "frame", 0, 0, 400, 300, "One"), mk("s", "sticky", 10, 10, 50, 50)];
    expect(slides(items).map((s) => s.title)).toEqual(["One", "Two", "Three"]);
    expect(slides([mk("s", "sticky", 10, 20, 50, 60)])).toEqual([{ x: 10, y: 20, w: 50, h: 60, title: "", id: null }]);
    expect(slides([])).toEqual([]);
  });

  it("fits a box in the screen and crops the SVG to a frame", () => {
    const v = fitBox({ x: 100, y: 100, w: 400, h: 200 }, 1000, 600, 50);
    expect(v.zoom).toBe(2.25);
    expect(v.x + 300 * v.zoom).toBe(500); // the box centre lands on the screen centre
    expect(v.y + 200 * v.zoom).toBe(300);
    const svg = toSvg([mk("f", "frame", 0, 0, 400, 300, "One"), mk("i", "image", 10, 10, 50, 50, "abc.png")], {}, "B", { box: { x: 0, y: 0, w: 400, h: 300 }, images: { "abc.png": "data:image/png;base64,AA" } });
    expect(svg).toContain('viewBox="0 0 400 300"');
    expect(svg).toContain('<image href="data:image/png;base64,AA"');
    expect(visibleBox({ x: -200, y: -100, zoom: 2 }, 800, 600)).toEqual({ x: 100, y: 50, w: 400, h: 300 });
    expect(union({ x: 0, y: 0, w: 10, h: 10 }, { x: 5, y: -5, w: 10, h: 10 })).toEqual({ x: 0, y: -5, w: 15, h: 15 });
  });
});
