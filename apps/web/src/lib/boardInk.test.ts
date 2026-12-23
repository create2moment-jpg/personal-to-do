import { describe, expect, it } from "vitest";
import { type BoardItem, toSvg } from "./board";
import { dotsOf, nearlyStraight, parsePen, smoothPath, strokeArt, strokeItem, touched, type Pen } from "./boardInk";
import { boardDeck } from "./boardPptx";

const pen: Pen = { kind: "pen", width: 6, color: "#d93f3f", marker: "#4cd964" };
const line = (n: number, f: (k: number) => number = () => 0) => Array.from({ length: n }, (_, k) => ({ x: k * 10, y: f(k) }));
const old: BoardItem = { id: "o", kind: "drawing", x: 0, y: 0, w: 100, h: 50, z: 1, text: "0,0 50,50 100,0", color: "#3b3b45", style: { vw: 100, vh: 50, stroke: 3 }, ref_type: null, ref_id: null, from_id: null, to_id: null };

describe("pens", () => {
  it("draws a stroke from before exactly as it did", () => {
    expect(strokeArt(old)).toBeNull();
    expect(toSvg([old], {}, "t")).toContain('<polyline points="0,0 50,50 100,0" fill="none" stroke="#3b3b45" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/>');
  });

  it("keeps the pen's colour and width, pressure only from a real pen", () => {
    const plain = strokeItem(line(5, (k) => (k % 2) * 20), pen, 1, 2)!;
    expect(plain).toMatchObject({ color: "#d93f3f", style: { stroke: 6, smooth: 1 } });
    expect(plain.style.press).toBeUndefined();
    const pressed = strokeItem(line(5, (k) => (k % 2) * 20).map((p, k) => ({ ...p, p: k / 4 })), pen, 1, 2)!;
    expect(pressed.style.press).toBe("02579");
    expect(strokeArt(pressed)!.area).toBe(true);
    expect(strokeItem([{ x: 0, y: 0 }], pen, 1, 2)).toBeNull();
  });

  it("thins many points without losing their pressure", () => {
    const i = strokeItem(Array.from({ length: 5000 }, (_, k) => ({ x: k, y: Math.sin(k / 20) * 100, p: 0.5 })), pen, 1, 2)!;
    expect(i.text.length).toBeLessThan(10_000);
    expect((i.style.press as string).length).toBe(i.text.split(" ").length);
    expect(JSON.stringify(i.style).length).toBeLessThan(2000);
    expect(dotsOf(i).every((p) => p.p !== undefined)).toBe(true);
  });

  it("marks with the marker: see-through in every export", () => {
    const m = strokeItem(line(4), { ...pen, kind: "marker" }, 1, 2)!;
    expect(m).toMatchObject({ color: "#4cd964", style: { pen: "marker", stroke: 18 } });
    expect(toSvg([m], {}, "t")).toContain("mix-blend-mode:multiply");
    expect(boardDeck([m], {}, "t").slides[0]!.items[0]).toMatchObject({ type: "line", opacity: 0.45 });
  });

  it("rounds turns, a sharp corner only a little", () => {
    const d = smoothPath([{ x: 0, y: 0 }, { x: 100, y: 0 }, { x: 100, y: 100 }]);
    expect(d).toBe("M0,0L96,0Q100,0 100,4L100,100");
  });

  it("erases only the strokes it touches, never a pinned one", () => {
    const a = strokeItem(line(11), pen, 1, 1)!;
    const b = strokeItem(line(11, () => 100), pen, 1, 2)!;
    expect(touched([a, b], { x: 50, y: -20 }, { x: 50, y: 20 }, 4)).toEqual([a.id]);
    expect(touched([a, b], { x: 50, y: 40 }, { x: 55, y: 60 }, 4)).toEqual([]);
    expect(touched([a, b], { x: 50, y: -20 }, { x: 50, y: 120 }, 4)).toEqual([a.id, b.id]);
    expect(touched([{ ...a, style: { ...a.style, pinned: true } }], { x: 50, y: -20 }, { x: 50, y: 20 }, 4)).toEqual([]);
    expect(touched([old], { x: 50, y: 40 }, { x: 50, y: 60 }, 4)).toEqual(["o"]);
  });

  it("passes over 500 long strokes quickly", () => {
    const many = Array.from({ length: 500 }, (_, n) => strokeItem(Array.from({ length: 200 }, (_, k) => ({ x: k * 4, y: n * 8 + (k % 2) * 6 })), pen, 1, n)!);
    const t = performance.now();
    for (let k = 0; k < 100; k++) touched(many, { x: k * 7, y: k * 30 }, { x: k * 7 + 5, y: k * 30 + 20 }, 8);
    expect(performance.now() - t).toBeLessThan(1500);
  });

  it("straightens only what is already nearly straight", () => {
    expect(nearlyStraight(line(20, (k) => k % 2), 1)).toBe(true);
    expect(nearlyStraight(line(20, (k) => Math.sin(k / 3) * 40), 1)).toBe(false);
    expect(nearlyStraight(line(3), 1)).toBe(false); // too short to mean anything
  });

  it("remembers the pen, but never comes back as the eraser", () => {
    expect(parsePen('{"kind":"marker","width":2,"color":"#2f7de1","marker":"#ff6fae"}')).toEqual({ kind: "marker", width: 2, color: "#2f7de1", marker: "#ff6fae" });
    expect(parsePen('{"kind":"eraser","width":99,"color":"url(x)"}')).toEqual({ kind: "pen", width: 3, color: "#3b3b45", marker: "#ffd60a" });
    expect(parsePen("not json").width).toBe(3);
  });
});
