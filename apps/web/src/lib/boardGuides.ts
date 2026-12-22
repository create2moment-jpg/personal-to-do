/** Moving and resizing items by hand: lining up with other items, equal gaps, the grid (no React). */
import { type Box, snap } from "./board";

export type Handle = "n" | "ne" | "e" | "se" | "s" | "sw" | "w" | "nw";
export const HANDLES: Handle[] = ["n", "e", "s", "w", "ne", "se", "sw", "nw"];
interface Line {
  x1: number;
  y1: number;
  x2: number;
  y2: number;
}
export interface Guides {
  /** Edges or middles that are in line. */
  lines: Line[];
  /** Gaps that are equal. */
  gaps: Line[];
}
export interface SnapTo {
  /** The other items that can be seen. */
  others: Box[];
  /** How near counts, in board units. */
  near: number;
  /** False: nothing is pulled; what happens to be in line is still shown. */
  on: boolean;
}
type Axis = "x" | "y";
const size = (a: Axis) => (a === "x" ? "w" : "h");
const end = (b: Box, a: Axis) => b[a] + b[size(a)];
const mid = (b: Box, a: Axis) => b[a] + b[size(a)] / 2;
const cross = (a: Axis): Axis => (a === "x" ? "y" : "x");
const EVEN = 0.5; // this near is the same place

/** The items beside this one along an axis (they share some height, or width), nearest first on each side. */
function beside(b: Box, others: Box[], a: Axis, slack: number) {
  const c = cross(a);
  const lane = others.filter((o) => o[c] < end(b, c) && end(o, c) > b[c]);
  const before = (at: number) => lane.reduce<Box | null>((best, o) => (end(o, a) <= at && (!best || end(o, a) > end(best, a)) ? o : best), null);
  const after = (at: number) => lane.reduce<Box | null>((best, o) => (o[a] >= at && (!best || o[a] < best[a]) ? o : best), null);
  const l = before(b[a] + slack);
  const r = after(end(b, a) - slack);
  return { l, r, ll: l && before(l[a]), rr: r && after(end(r, a)) };
}
/** Where the item would have to start for its gaps to be equal to each other or to the next ones. */
function evenStarts(b: Box, others: Box[], a: Axis, slack: number): number[] {
  const { l, r, ll, rr } = beside(b, others, a, slack);
  const out: number[] = [];
  const s = b[size(a)];
  if (l && r && r[a] - end(l, a) > s) out.push((end(l, a) + r[a] - s) / 2);
  if (l && ll && l[a] - end(ll, a) > EVEN) out.push(end(l, a) + l[a] - end(ll, a));
  if (r && rr && rr[a] - end(r, a) > EVEN) out.push(r[a] - (rr[a] - end(r, a)) - s);
  return out;
}

/** What is in line and evenly spaced around this box, to draw it. */
export function guidesFor(b: Box, others: Box[]): Guides {
  const lines: Line[] = [];
  const gaps: Line[] = [];
  for (const a of ["x", "y"] as const) {
    const c = cross(a);
    const found = new Map<number, [number, number]>();
    const add = (at: number, o: Box) => {
      const key = Math.round(at * 2) / 2;
      const [lo, hi] = found.get(key) ?? [b[c], end(b, c)];
      found.set(key, [Math.min(lo, o[c]), Math.max(hi, end(o, c))]);
    };
    for (const o of others) {
      const edges = [b[a], end(b, a)].filter((e) => Math.abs(o[a] - e) < EVEN || Math.abs(end(o, a) - e) < EVEN);
      for (const e of edges) add(e, o);
      if (edges.length < 2 && Math.abs(mid(o, a) - mid(b, a)) < EVEN) add(mid(b, a), o);
    }
    for (const [at, [lo, hi]] of found) lines.push(a === "x" ? { x1: at, y1: lo, x2: at, y2: hi } : { x1: lo, y1: at, x2: hi, y2: at });

    const { l, r, ll, rr } = beside(b, others, a, EVEN);
    const gap = (p: Box, q: Box) => q[a] - end(p, a);
    const pairs: [Box, Box][] = [];
    const even = (p: [Box, Box], q: [Box, Box]) => gap(...p) > EVEN && Math.abs(gap(...p) - gap(...q)) < EVEN && pairs.push(p, q);
    if (l && r) even([l, b], [b, r]);
    if (l && ll) even([ll, l], [l, b]);
    if (r && rr) even([b, r], [r, rr]);
    for (const [p, q] of new Map(pairs.map((x) => [`${x[0][a]}:${x[1][a]}`, x])).values()) {
      const at = (Math.max(p[c], q[c]) + Math.min(end(p, c), end(q, c))) / 2;
      gaps.push(a === "x" ? { x1: end(p, a), y1: at, x2: q[a], y2: at } : { x1: at, y1: end(p, a), x2: at, y2: q[a] });
    }
  }
  return { lines, gaps };
}

/** Where a moved box comes to rest: in line with another item or evenly spaced when that is near, else on the grid. */
export function snapMove(b: Box, to: SnapTo): { dx: number; dy: number; guides: Guides } {
  const move = { x: 0, y: 0 };
  if (to.on) {
    for (const a of ["x", "y"] as const) {
      let best = Infinity;
      const near = (d: number) => {
        if (Math.abs(d) <= to.near && Math.abs(d) < Math.abs(best)) best = d;
      };
      for (const o of to.others) {
        for (const e of [b[a], end(b, a)]) {
          near(o[a] - e);
          near(end(o, a) - e);
        }
        near(mid(o, a) - mid(b, a));
      }
      for (const s of evenStarts(b, to.others, a, to.near)) near(s - b[a]);
      move[a] = best === Infinity ? snap(b[a], true) - b[a] : best;
    }
  }
  return { dx: move.x, dy: move.y, guides: guidesFor({ ...b, x: b.x + move.x, y: b.y + move.y }, to.others) };
}

export const MIN_W = 40;
export const MIN_H = 30;
/** A box pulled by one of its handles; the opposite side stays. `keep`: the proportions stay too (corners). */
export function resizeBox(o: Box, handle: Handle, dx: number, dy: number, to: SnapTo, keep = false): { box: Box; guides: Guides } {
  const pull = { x: handle.includes("e") ? 1 : handle.includes("w") ? -1 : 0, y: handle.includes("s") ? 1 : handle.includes("n") ? -1 : 0 };
  const by = { x: dx, y: dy };
  const least = { x: Math.min(MIN_W, o.w), y: Math.min(MIN_H, o.h) };
  const next = { x: o.w, y: o.h };
  for (const a of ["x", "y"] as const) {
    if (!pull[a]) continue;
    const was = o[size(a)];
    let v = was + pull[a] * by[a];
    if (to.on && by[a]) {
      let best = Infinity;
      const edge = pull[a] > 0 ? o[a] + v : end(o, a) - v;
      for (const t of to.others) for (const e of [t[a], end(t, a)]) if (Math.abs(e - edge) <= to.near && Math.abs(e - edge) < Math.abs(best)) best = e - edge;
      v = best === Infinity ? snap(v, true) : v + pull[a] * best;
    }
    next[a] = Math.max(least[a], v);
  }
  if (keep && pull.x && pull.y && o.w && o.h) {
    const k = Math.max(least.x / o.w, least.y / o.h, Math.abs(next.x / o.w - 1) > Math.abs(next.y / o.h - 1) ? next.x / o.w : next.y / o.h);
    next.x = Math.round(o.w * k * 100) / 100;
    next.y = Math.round(o.h * k * 100) / 100;
  }
  const box = { x: pull.x < 0 ? o.x + o.w - next.x : o.x, y: pull.y < 0 ? o.y + o.h - next.y : o.y, w: next.x, h: next.y };
  return { box, guides: guidesFor(box, to.others) };
}
