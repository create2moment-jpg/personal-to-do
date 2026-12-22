import { describe, expect, it } from "vitest";
import { type BoardItem, bounds, toSvg } from "./board";
import { arrowShape, freezeArrows, holds, isLoose, linkedCopy, LINE_COLORS, looseEnd, mendArrow } from "./boardArrows";
import { applyStep, diffStep } from "./boardHistory";

const box = (id: string, x: number, y: number, w = 100, h = 60, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x, y, w, h, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const arrow = (from: string | null, to: string | null, style: BoardItem["style"] = { end: "arrow" }, extra: Partial<BoardItem> = {}): BoardItem => ({ ...box("arrow", 0, 0, 0, 0), kind: "connector", text: "", from_id: from, to_id: to, style, ...extra });
const mapOf = (items: BoardItem[]) => new Map(items.map((i) => [i.id, i]));

describe("board arrows", () => {
  it("draws the arrows of older boards exactly as before (the export byte for byte)", () => {
    const items = [box("a", 0, 0), box("b", 300, 200), arrow("a", "b", { end: "arrow" }, { text: "then" }), arrow("b", "a", { end: "none" }, { id: "plain" }), arrow("a", "b", {}, { id: "bare", color: "yellow" })];
    expect(toSvg(items, {}, "Old").replace(/<text[^>]*font-size="1[15]"[\s\S]*?<\/text>/g, "")).toBe(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="-40 -60 480 360" width="480" height="360" font-family="system-ui, -apple-system, &quot;Segoe UI&quot;, Roboto, &quot;Helvetica Neue&quot;, Arial, sans-serif"><title>Old</title><defs><clipPath id="tc-a"><rect x="0" y="0" width="100" height="60"/></clipPath><clipPath id="tc-b"><rect x="300" y="200" width="100" height="60"/></clipPath><marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#55555c"/></marker></defs><rect x="-40" y="-60" width="100%" height="100%" fill="#ffffff"/><rect x="0" y="0" width="100" height="60" rx="4" fill="#FDF1A5"/><g clip-path="url(#tc-a)"></g><rect x="300" y="200" width="100" height="60" rx="4" fill="#FDF1A5"/><g clip-path="url(#tc-b)"></g><line x1="95" y1="60" x2="305" y2="200" stroke="#55555c" stroke-width="2" marker-end="url(#arrow)"/><text x="200" y="124" font-size="12" text-anchor="middle" fill="#55555c">then</text><line x1="305" y1="200" x2="95" y2="60" stroke="#55555c" stroke-width="2" /><line x1="95" y1="60" x2="305" y2="200" stroke="#55555c" stroke-width="2" marker-end="url(#arrow)"/></svg>`,
    );
  });

  it("follows its items, whatever the route", () => {
    for (const route of ["straight", "elbow", "curved"] as const) {
      const c = arrow("a", "b", { route });
      const s = arrowShape(c, mapOf([box("a", 0, 0), box("b", 300, 0)]))!;
      expect([s.from, s.to]).toEqual([{ x: 100, y: 30 }, { x: 300, y: 30 }]);
      const moved = arrowShape(c, mapOf([box("a", 0, 0, 160), box("b", 300, 400)]))!;
      if (route !== "straight") expect([moved.from, moved.to]).toEqual([{ x: 80, y: 60 }, { x: 350, y: 400 }]); // the sides that face each other
      expect(moved.d.startsWith(`M${moved.from.x},${moved.from.y}`)).toBe(true);
      expect(moved.d.endsWith(`${moved.to.x},${moved.to.y}`)).toBe(true);
    }
  });

  it("has loose ends, which move with the arrow", () => {
    const c = arrow("a", null, { toAt: [250, 130] }, { x: 50, y: 20 });
    const s = arrowShape(c, mapOf([box("a", 0, 0)]))!;
    expect(s.to).toEqual({ x: 300, y: 150 });
    expect(arrowShape({ ...c, x: 60, y: 10 }, mapOf([box("a", 0, 0)]))!.to).toEqual({ x: 310, y: 140 });
    expect(isLoose(c)).toBe(true);
    expect(looseEnd(c, { x: 400, y: 5.04 })).toEqual([350, -15]);
    expect(bounds([box("a", 0, 0), c])).toEqual({ x: 0, y: 0, w: 300, h: 150 });
    const has = (id: string) => id === "a";
    expect(holds(c, has)).toBe(true);
    expect(holds(arrow("a", "gone"), has)).toBe(false);
    expect(arrowShape(arrow("a", "gone"), mapOf([box("a", 0, 0)]))).toBeNull();
  });

  it("draws an end without a readable place beside the other end, and gives it a place when the arrow is saved", () => {
    const at = mapOf([box("a", 0, 0)]);
    for (const toAt of [undefined, "new", { x: 1 }, [1, 2, 3], [9e9, 1]]) {
      const c = arrow("a", null, { toAt } as unknown as BoardItem["style"]);
      expect(arrowShape(c, at)!.to).toEqual({ x: 220, y: 30 });
      expect(holds(c, (id) => id === "a")).toBe(true); // it is kept
      expect(mendArrow(c, at).style.toAt).toEqual([220, 30]);
      expect(freezeArrows([c], [...at.values(), c])[0]!.style.toAt).toEqual([220, 30]);
    }
    expect(arrowShape(arrow(null, "a", {}), at)!.from).toEqual({ x: -120, y: 30 });
    expect(arrowShape(arrow(null, null, {}), at)).not.toBeNull();
    const fine = arrow("a", null, { toAt: [1, 2] });
    expect(mendArrow(fine, at)).toBe(fine);
  });

  it("copies an arrow without its items as an arrow with loose ends in the same place", () => {
    const all = [box("a", 0, 0), box("b", 300, 0), arrow("a", "b", { route: "curved", lineColor: "red" })];
    const [c] = freezeArrows([all[2]!], all);
    expect([c!.from_id, c!.to_id, c!.style.route, c!.style.lineColor]).toEqual([null, null, "curved", "red"]);
    const s = arrowShape(c!, new Map())!;
    expect([s.from, s.to]).toEqual([{ x: 100, y: 30 }, { x: 300, y: 30 }]);
    expect(freezeArrows(all, all)[2]).toBe(all[2]); // with both items: joined as it was
  });

  it("draws an unknown word of a newer version as a plain arrow, and exports what it knows", () => {
    const at = mapOf([box("a", 0, 0), box("b", 300, 0)]);
    expect(arrowShape(arrow("a", "b", { route: "loop" as never }), at)!.d).toBe(arrowShape(arrow("a", "b"), at)!.d);
    const svg = toSvg([...at.values(), arrow("a", "b", { route: "elbow", start: "arrow", end: "none", line: "dashed", stroke: 4, lineColor: "red" })], {}, "New");
    expect(svg).toContain(`stroke="${LINE_COLORS.red}" stroke-width="4" stroke-dasharray="16 12" marker-start="url(#arrow-red-4)"`);
    expect(svg).toContain('<marker id="arrow-red-4"');
    expect(svg).not.toContain("marker-end");
    expect(toSvg([arrow("a", "b", { lineColor: '"><script>' })], {}, "x")).not.toContain("<script>");
  });

  it("has line colours that can be seen on both themes", () => {
    const lum = (hex: string) => [1, 3, 5].map((n) => parseInt(hex.slice(n, n + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4)).reduce((t, v, n) => t + v * [0.2126, 0.7152, 0.0722][n]!, 0);
    const ratio = (a: string, b: string) => (Math.max(lum(a), lum(b)) + 0.05) / (Math.min(lum(a), lum(b)) + 0.05);
    for (const hex of Object.values(LINE_COLORS)) for (const bg of ["#f0f0ed", "#ffffff", "#0b0b0c", "#1b1b1f"]) expect(ratio(hex, bg), `${hex} on ${bg}`).toBeGreaterThan(3);
  });

  it("undoes a new look, a moved end and a delete exactly", () => {
    const start = [box("a", 0, 0), box("b", 300, 0), arrow("a", "b", { end: "arrow", newer: 1 })];
    const change = (f: (i: BoardItem) => BoardItem) => start.map((i) => (i.id === "arrow" ? f(i) : i));
    for (const next of [change((i) => ({ ...i, style: { ...i.style, route: "elbow", stroke: 4 } })), change((i) => ({ ...i, to_id: null, style: { ...i.style, toAt: [9, 9] } })), [start[0]!]]) {
      const step = diffStep(start, next)!;
      const back = applyStep(next, step, "undo").items;
      expect(mapOf(back)).toEqual(mapOf(start));
      expect(mapOf(applyStep(back, step, "redo").items)).toEqual(mapOf(next));
    }
  });

  it("makes a linked copy on the chosen side, in free room", () => {
    const a = box("a", 0, 0, 100, 60, { color: "blue", style: { size: "l", votes: 3 } });
    const r = linkedCopy([a], "a", "right")!;
    expect(r.items).toHaveLength(3);
    const [, copy, link] = r.items;
    expect([copy!.x, copy!.y, copy!.w, copy!.color, copy!.text, copy!.style]).toEqual([180, 0, 100, "blue", "", { size: "l" }]);
    expect([link!.from_id, link!.to_id]).toEqual(["a", copy!.id]);
    const second = linkedCopy(r.items, "a", "right")!.items.find((i) => i.id !== copy!.id && i.kind === "sticky" && i.id !== "a")!;
    expect([second.x, second.y]).toEqual([180, 84]); // below the first one
    expect(linkedCopy([a], "a", "up")!.items[1]!.y).toBe(-140);
    expect(linkedCopy([box("t", 0, 0, 200, 90, { kind: "card", ref_type: "task", ref_id: "x" })], "t", "down")!.items[1]).toMatchObject({ kind: "sticky", ref_id: null, x: 10, y: 170 });
  });
});
