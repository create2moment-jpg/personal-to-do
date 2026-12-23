import { describe, expect, it } from "vitest";
import { arrange, layoutDiagram, type Layout, sizeBoxes } from "./diagramLayout";
import { type Diagram, MAX_BOXES, parseDiagram } from "./diagramText";

const rand = (seed: number) => () => ((seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648);
const overlaps = (l: Layout) => {
  const all = [...l.boxes];
  const out: string[] = [];
  for (let i = 0; i < all.length; i++)
    for (let j = i + 1; j < all.length; j++) {
      const [a, b] = [all[i]![1], all[j]![1]];
      if (a.x < b.x + b.w + 8 && b.x < a.x + a.w + 8 && a.y < b.y + b.h + 8 && b.y < a.y + a.h + 8) out.push(`${all[i]![0]} / ${all[j]![0]}`);
    }
  return out;
};
const lay = (text: string, direction: "TD" | "LR" = "TD") => {
  const d = parseDiagram(text);
  return layoutDiagram(d, sizeBoxes(d.nodes), direction);
};
const cx = (l: Layout, k: string) => l.boxes.get(k)!.x + l.boxes.get(k)!.w / 2;

describe("laying out a drawing", () => {
  it("puts a flow in layers with equal gaps and one size per layer", () => {
    const l = lay("A -> B -> C -> D");
    const ys = ["a", "b", "c", "d"].map((k) => l.boxes.get(k)!);
    expect(new Set(ys.map((b) => b.x)).size).toBe(1);
    expect(new Set([ys[1]!.y - ys[0]!.y, ys[2]!.y - ys[1]!.y, ys[3]!.y - ys[2]!.y]).size).toBe(1);
    const side = lay("A -> B\nA -> C: no\nB -> D\nC -> D");
    expect(side.boxes.get("b")!.y).toBe(side.boxes.get("c")!.y);
    expect(side.boxes.get("b")!.h).toBe(side.boxes.get("c")!.h);
    expect(cx(side, "a")).toBeCloseTo((cx(side, "b") + cx(side, "c")) / 2, -0.5);
    expect(cx(side, "d")).toBeCloseTo((cx(side, "b") + cx(side, "c")) / 2, -0.5);
  });
  it("runs to the right when asked", () => {
    const l = lay("A -> B -> C", "LR");
    expect(l.boxes.get("a")!.y).toBe(l.boxes.get("c")!.y);
    expect(l.boxes.get("b")!.x).toBeGreaterThan(l.boxes.get("a")!.x);
  });
  it("centres a tree over its branches", () => {
    const l = lay("Root\n  One\n    a1\n    a2\n    a3\n  Two\n  Three\n    c1");
    expect(cx(l, "one")).toBeCloseTo(cx(l, "a2"), 0);
    expect(cx(l, "root")).toBeCloseTo((cx(l, "one") + cx(l, "three")) / 2, 0);
    expect(cx(l, "three")).toBeCloseTo(cx(l, "c1"), 0);
    expect(overlaps(l)).toEqual([]);
  });
  it("draws a ring as a loop, not as a line", () => {
    for (const n of [2, 3, 4, 5, 8, 9]) {
      const l = lay(Array.from({ length: n }, (_, i) => `S${i} -> S${(i + 1) % n}`).join("\n"));
      expect(l.boxes.size).toBe(n);
      expect(overlaps(l)).toEqual([]);
      expect(new Set([...l.boxes.values()].map((b) => b.x)).size).toBeGreaterThan(1);
      expect(l.h).toBeLessThan((n / 2 + 1) * 130);
    }
  });
  it("keeps separate parts apart", () => {
    const l = lay("A -> B\nC -> D\nE\nF");
    expect(overlaps(l)).toEqual([]);
    expect(l.boxes.size).toBe(6);
  });
  it("chooses the direction that fits a screen when the text does not say", () => {
    const tree = parseDiagram(`Root\n${Array.from({ length: 14 }, (_, i) => `  Branch ${i}`).join("\n")}`);
    expect(arrange(tree).direction).toBe("LR");
    expect(arrange(parseDiagram("A -> B -> C")).direction).toBe("TD");
    expect(arrange(parseDiagram("TD\nA -> B")).direction).toBe("TD");
  });
  it("makes room for the words", () => {
    const d = parseDiagram("Check whether every single parcel has a readable address label on it? -> Internationalisationbevollmächtigter");
    const sizes = [...sizeBoxes(d.nodes).values()];
    expect(sizes[0]!.h).toBeGreaterThan(92);
    expect(sizes[1]!.w).toBeGreaterThanOrEqual(200);
  });
  it("random graphs: nothing overlaps, every box is placed, twice the same", () => {
    for (let seed = 1; seed <= 250; seed++) {
      const r = rand(seed);
      const n = 1 + Math.floor(r() * MAX_BOXES);
      const kind = seed % 3; // any graph, mostly a tree, a chain with a few extra arrows
      const nodes = Array.from({ length: n }, (_, i) => ({ key: `k${i}`, name: r() < 0.2 ? `A longer name of box number ${i}` : `Box ${i}`, shape: (["rect", "rect", "rect", "diamond", "ellipse"] as const)[Math.floor(r() * 5)]! }));
      const at = () => `k${Math.floor(r() * n)}`;
      const edges = [
        ...(kind === 0 ? [] : nodes.slice(1).map((m, i) => ({ from: `k${kind === 1 ? Math.floor(r() * (i + 1)) : i}`, to: m.key }))),
        ...Array.from({ length: kind === 0 ? Math.floor(r() * n * 1.6) : Math.floor(r() * 4) }, () => ({ from: at(), to: at() })),
      ]
        .filter((e) => e.from !== e.to)
        .map((e) => ({ ...e, label: r() < 0.2 ? "yes" : "", dashed: false, head: true }));
      const d: Diagram = { nodes, edges, direction: r() < 0.5 ? "LR" : "TD", problems: [] };
      const l = arrange(d);
      expect(l.boxes.size, `seed ${seed}`).toBe(n);
      expect(overlaps(l), `seed ${seed}`).toEqual([]);
      expect([...l.boxes.values()].every((b) => [b.x, b.y, b.w, b.h].every(Number.isInteger) && b.x >= 0 && b.y >= 0 && b.x + b.w <= l.w + 1 && b.y + b.h <= l.h + 1), `seed ${seed}`).toBe(true);
      expect([...arrange(d).boxes]).toEqual([...l.boxes]);
    }
  });
  it("goes on in a further column when a flow gets long, and not before", () => {
    const chain = (n: number) => parseDiagram(Array.from({ length: n - 1 }, (_, i) => `Step ${i} -> Step ${i + 1}`).join("\n"));
    const short = arrange(chain(10));
    expect(new Set([...short.boxes.values()].map((b) => b.x)).size).toBe(1);
    const long = arrange(chain(40));
    expect(long.h).toBeLessThan(long.w * 2);
    expect(Math.min(1300 / long.w, 900 / long.h)).toBeGreaterThan(0.6);
    expect(overlaps(long)).toEqual([]);
    expect(long.boxes.get("step 39")!.x).toBeGreaterThan(long.boxes.get("step 0")!.x);
    // what is changed later is laid out unfolded
    expect(new Set([...arrange(chain(40), sizeBoxes(chain(40).nodes), false).boxes.values()].map((b) => b.x)).size).toBe(1);
  });
});
