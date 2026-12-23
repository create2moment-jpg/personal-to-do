import { describe, expect, it } from "vitest";
import { type BoardItem, toSvg } from "./board";
import { arrowShape } from "./boardArrows";
import { canFit, fitArrows, fitCounts, fitRoutes } from "./boardFit";
import { applyStep, diffStep } from "./boardHistory";

const box = (id: string, x: number, y: number, w = 100, h = 60, extra: Partial<BoardItem> = {}): BoardItem => ({ id, kind: "sticky", x, y, w, h, z: 1, text: id, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null, ...extra });
const arrow = (id: string, from: string | null, to: string | null, extra: Partial<BoardItem> = {}): BoardItem => ({ ...box(id, 0, 0, 0, 0), kind: "connector", text: "", from_id: from, to_id: to, style: { end: "arrow" }, ...extra });
const mapOf = (items: BoardItem[]) => new Map(items.map((i) => [i.id, i]));
const routeOf = (items: BoardItem[], id: string) => fitRoutes(mapOf(fitArrows(items) ?? items)).get(id)!.points;
const inside = (p: { x: number; y: number }, b: BoardItem, by = 0.5) => p.x > b.x + by && p.x < b.x + b.w - by && p.y > b.y + by && p.y < b.y + b.h - by;
/** Points along the route. */
const walk = (points: { x: number; y: number }[]) => points.slice(1).flatMap((q, n) => Array.from({ length: 101 }, (_, k) => ({ x: points[n]!.x + ((q.x - points[n]!.x) * k) / 100, y: points[n]!.y + ((q.y - points[n]!.y) * k) / 100 })));
const upright = (points: { x: number; y: number }[]) => points.slice(1).every((q, n) => Math.abs(q.x - points[n]!.x) < 0.05 || Math.abs(q.y - points[n]!.y) < 0.05);

describe("fitting an arrow", () => {
  it("is straight between items in line, also when they are a little off and of other sizes", () => {
    expect(routeOf([box("a", 0, 0), box("b", 300, 8, 100, 80), arrow("c", "a", "b")], "c")).toEqual([{ x: 100, y: 39 }, { x: 300, y: 39 }]);
    expect(routeOf([box("a", 0, 0), box("b", 4, 200), arrow("c", "a", "b")], "c")).toEqual([{ x: 52, y: 60 }, { x: 52, y: 200 }]);
  });

  it("meets a diamond at its tip", () => {
    const d = box("d", 0, 0, 180, 110, { kind: "shape", style: { shape: "diamond" } });
    expect(routeOf([d, box("b", 300, 14, 180, 90), arrow("c", "d", "b")], "c")).toEqual([{ x: 180, y: 55 }, { x: 300, y: 55 }]);
  });

  it("else takes an elbow with square corners, between the sides that face each other", () => {
    const p = routeOf([box("a", 0, 0), box("b", 320, 200), arrow("c", "a", "b")], "c");
    expect(upright(p)).toBe(true);
    expect(p.length).toBeGreaterThan(2);
    expect(p.length).toBeLessThan(6);
    expect(p[0]!.x === 100 || p[0]!.y === 60).toBe(true);
  });

  it("goes around an item that stands between, with at most three bends", () => {
    const wall = box("w", 200, -40, 80, 140);
    const items = [box("a", 0, 0), box("b", 400, 0), wall, arrow("c", "a", "b")];
    const p = routeOf(items, "c");
    expect(walk(p).some((q) => inside(q, wall))).toBe(false);
    expect(p.length - 2).toBeLessThanOrEqual(3);
    expect(upright(p)).toBe(true);
  });

  it("spreads several arrows on one side evenly, in an order that does not cross", () => {
    const items = [box("a", 0, 100, 100, 90), box("t", 300, 45), box("m", 300, 115), box("u", 300, 185), arrow("1", "u", "a"), arrow("2", "t", "a"), arrow("3", "m", "a")];
    const routes = fitRoutes(mapOf(fitArrows(items)!));
    const ys = ["2", "3", "1"].map((id) => routes.get(id)!.points.at(-1)!);
    expect(ys.map((p) => p.x)).toEqual([100, 100, 100]);
    expect(ys.map((p) => p.y)).toEqual([122.5, 145, 167.5]);
  });

  it("branches a tree from one trunk, to the side and downwards", () => {
    for (const down of [false, true]) {
      const at = (id: string, along: number, across: number) => (down ? box(id, across * 2, along, 160, 60) : box(id, along, across, 160, 60));
      const kids = [0, 88, 196, 284, 372].map((v, n) => at(`k${n}`, 232, v));
      const routes = fitRoutes(mapOf(fitArrows([at("p", 0, 196), ...kids, ...kids.map((k, n) => arrow(`c${n}`, "p", k.id))])!));
      const all = [...routes.values()].map((r) => r.points);
      const axis = down ? "y" : "x";
      expect(new Set(all.map((p) => `${p[0]!.x},${p[0]!.y}`)).size).toBe(1); // one start
      expect(new Set(all.filter((p) => p.length > 2).map((p) => p[1]![axis]))).toEqual(new Set([down ? 146 : 196])); // one trunk
    }
  });

  it("keeps the two arrows between the same two items apart", () => {
    const routes = fitRoutes(mapOf(fitArrows([box("a", 0, 0), box("b", 300, 0), arrow("1", "a", "b"), arrow("2", "b", "a")])!));
    expect(routes.get("1")!.points[0]!.y).not.toBe(routes.get("2")!.points[0]!.y);
    for (const r of routes.values()) expect(r.points).toHaveLength(2);
  });

  it("ends on the outline of an ellipse and a diamond", () => {
    for (const shape of ["ellipse", "diamond"] as const) {
      const a = box("a", 0, 0, 100, 90, { kind: "shape", style: { shape } });
      const routes = fitRoutes(mapOf(fitArrows([a, box("t", 300, -100), box("u", 300, 100), arrow("1", "a", "t"), arrow("2", "a", "u")])!));
      for (const r of routes.values()) {
        const p = r.points[0]!;
        const [kx, ky] = [Math.abs(p.x - 50) / 50, Math.abs(p.y - 45) / 45];
        expect(shape === "diamond" ? kx + ky : kx * kx + ky * ky).toBeCloseTo(1, 5);
      }
    }
  });

  it("stands the label clear of boxes and of other labels", () => {
    const items = [box("a", 0, 0), box("b", 500, 0), box("w", 250, -70, 100, 90), arrow("1", "a", "b", { text: "approved" }), arrow("2", "a", "b", { text: "sent back" })];
    const fitted = fitArrows(items)!;
    const routes = fitRoutes(mapOf(fitted));
    const labels = ["1", "2"].map((id) => {
      const l = routes.get(id)!.label;
      return { x: l.x - 30, y: l.y - 18, w: 60, h: 15 };
    });
    for (const l of labels) for (const b of fitted.filter((i) => i.kind === "sticky")) expect(l.x < b.x + b.w && l.x + l.w > b.x && l.y < b.y + b.h && l.y + l.h > b.y).toBe(false);
    const [p, q] = labels as [(typeof labels)[0], (typeof labels)[0]];
    expect(p.x < q.x + q.w && p.x + p.w > q.x && p.y < q.y + q.h && p.y + p.h > q.y).toBe(false);
  });

  it("leaves alone what was shaped by hand, pinned, loose or on itself", () => {
    const items = [box("a", 0, 0), box("b", 300, 200), arrow("hand", "a", "b", { style: { route: "curved" } }), arrow("elbow", "a", "b", { style: { route: "elbow" } }), arrow("pin", "a", "b", { style: { pinned: true } }), arrow("loose", "a", null, { style: { toAt: [5, 5] } }), arrow("self", "a", "a")];
    expect(fitArrows(items)).toBeNull();
    for (const c of items.slice(2)) expect(canFit(c, mapOf(items))).toBe(false);
  });

  it("fits only the arrows that were chosen, or whose two items were", () => {
    const items = [box("a", 0, 0), box("b", 300, 0), box("c", 600, 0), arrow("ab", "a", "b"), arrow("bc", "b", "c")];
    expect(fitArrows(items, new Set(["a", "b"]))!.filter((i) => i.style.fit).map((i) => i.id)).toEqual(["ab"]);
    expect(fitArrows(items, new Set(["bc"]))!.filter((i) => i.style.fit).map((i) => i.id)).toEqual(["bc"]);
    expect(fitArrows(items, new Set(["a"]))).toBeNull();
  });

  it("changes nothing more the second time, moves nothing, and undo gives back exactly what was there", () => {
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let round = 0; round < 40; round++) {
      const boxes = Array.from({ length: 3 + rnd(10) }, (_, n) => box(`b${n}`, rnd(1200), rnd(800), 60 + rnd(160), 40 + rnd(100), rnd(4) === 0 ? { style: { pinned: true } } : {}));
      const arrows = Array.from({ length: 1 + rnd(8) }, (_, n) => arrow(`c${n}`, `b${rnd(boxes.length)}`, `b${rnd(boxes.length)}`, { text: rnd(2) ? "yes" : "" }));
      const items = [...boxes, ...arrows];
      const next = fitArrows(items) ?? items;
      expect(fitArrows(next)).toBeNull();
      for (const b of boxes) expect(next.find((i) => i.id === b.id)).toBe(b);
      const step = diffStep(items, next);
      if (step) expect(applyStep(next, step, "undo").items).toEqual(items);
      const byId = mapOf(next);
      for (const c of next.filter((i) => i.style.fit)) {
        const s = arrowShape(c, byId)!;
        expect(Number.isFinite(s.from.x + s.from.y + s.to.x + s.to.y + s.mid.x + s.mid.y)).toBe(true);
        expect(upright(fitRoutes(byId).get(c.id)!.points)).toBe(true);
      }
    }
  });

  it("is drawn the same in the export", () => {
    const items = fitArrows([box("a", 0, 0), box("b", 320, 200), arrow("c", "a", "b", { text: "next" })])!;
    const s = arrowShape(items[2]!, mapOf(items))!;
    const svg = toSvg(items, {}, "Fitted");
    expect(svg).toContain(`d="${s.d}"`);
    expect(svg).toContain(`x="${s.mid.x}" y="${s.mid.y - 6}"`);
  });

  it("works a board out once per change, and only near what moved (500 items, 200 fitted arrows)", () => {
    const boxes = Array.from({ length: 500 }, (_, n) => box(`b${n}`, (n % 25) * 220, Math.floor(n / 25) * 140, 160, 90));
    const arrows = Array.from({ length: 200 }, (_, n) => arrow(`c${n}`, `b${2 * n}`, `b${2 * n + (n % 7) * 26 + 1}`, { text: n % 5 ? "" : "yes" }));
    const items = fitArrows([...boxes, ...arrows])!;
    const first = mapOf(items);
    for (const c of items.filter((i) => i.style.fit)) arrowShape(c, first); // a screen asks for every arrow
    const frames = Array.from({ length: 20 }, (_, n) => mapOf(items.map((i) => (i.id === "b0" ? { ...i, x: n + 1 } : i))));
    const before = { ...fitCounts };
    const t = performance.now();
    for (const byId of frames) for (const c of byId.values()) if (c.style.fit) arrowShape(c, byId);
    const each = (performance.now() - t) / frames.length;
    console.log(`200 fitted arrows among 500 items: ${each.toFixed(1)} ms a frame, ${(fitCounts.chosen - before.chosen) / frames.length} ways chosen again`);
    expect(fitCounts.layouts - before.layouts).toBe(frames.length);
    expect((fitCounts.chosen - before.chosen) / frames.length).toBeLessThan(20);
    expect(each).toBeLessThan(250); // wide: the machine may be busy
  });

  it("costs nothing on a board without fitted arrows", () => {
    const items = [box("a", 0, 0), box("b", 300, 0), arrow("c", "a", "b")];
    const before = { ...fitCounts };
    arrowShape(items[2]!, mapOf(items));
    expect(fitCounts).toEqual(before);
  });
});
