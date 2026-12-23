/** Arrows that fit the boxes (no React). A fitted arrow says so in its style (`fit`); where it runs is worked out from the
 *  items as they are now, so it follows them, and screen, exports and slides draw the same thing. An arrow without it is
 *  drawn as before. Nothing here moves or changes an item. */
import { moreShapeOf, sidePoint } from "./boardShapes";
import { type Box, type BoardItem, isBox } from "./board";
import type { ArrowShape, Point } from "./boardArrows";

export type FitSide = "l" | "r" | "u" | "d";
/** What a fitted arrow needs: its corners (first and last are on the items) and where its label stands. */
export interface FitRoute {
  points: Point[];
  label: Point;
}

const STUB = 20; // how far an arrow leaves a box before it may turn
const AWAY = 16; // how far it keeps from a box it goes around
const CELL = 320;
const DIR: Record<FitSide, Point> = { l: { x: -1, y: 0 }, r: { x: 1, y: 0 }, u: { x: 0, y: -1 }, d: { x: 0, y: 1 } };
const flat = (s: FitSide) => s === "l" || s === "r"; // the arrow leaves sideways

const r1 = (v: number) => Math.round(v * 10) / 10;
const pt = (p: Point) => `${r1(p.x)},${r1(p.y)}`;
/** Lines through these points, with rounded corners. */
export function rounded(points: Point[], radius = 10): string {
  let d = `M${pt(points[0]!)}`;
  for (let n = 1; n < points.length - 1; n++) {
    const [a, c, b] = [points[n - 1]!, points[n]!, points[n + 1]!];
    const la = Math.hypot(a.x - c.x, a.y - c.y);
    const lb = Math.hypot(b.x - c.x, b.y - c.y);
    const r = Math.min(radius, la / 2, lb / 2);
    if (r < 0.5) continue; // no corner here
    d += ` L${pt({ x: c.x + ((a.x - c.x) / la) * r, y: c.y + ((a.y - c.y) / la) * r })} Q${pt(c)} ${pt({ x: c.x + ((b.x - c.x) / lb) * r, y: c.y + ((b.y - c.y) / lb) * r })}`;
  }
  return `${d} L${pt(points[points.length - 1]!)}`;
}

/** What an arrow goes around: what stands on the board. Frames hold items, pen strokes are only ink. */
const inTheWay = (i: BoardItem) => isBox(i) && i.kind !== "frame" && i.kind !== "drawing";
const endsOf = (c: BoardItem, byId: ReadonlyMap<string, BoardItem>): [BoardItem, BoardItem] | null => {
  const a = c.from_id ? byId.get(c.from_id) : undefined;
  const b = c.to_id ? byId.get(c.to_id) : undefined;
  return a && b && a !== b && isBox(a) && isBox(b) ? [a, b] : null;
};
export const isFitted = (c: BoardItem) => c.kind === "connector" && !!c.style.fit;
/** May this arrow be fitted: between two items, not pinned, and not shaped by hand (a route picked by the owner). */
export const canFit = (c: BoardItem, byId: ReadonlyMap<string, BoardItem>) =>
  c.kind === "connector" && !c.style.pinned && (isFitted(c) || !c.style.route || c.style.route === "straight") && !!endsOf(c, byId);

/** The items with the arrows among `ids` fitted (an arrow counts when it, or both its ends, are among them; without `ids`
 *  every arrow). What cannot or need not change stays the same object; null when nothing changes. */
export function fitArrows(items: BoardItem[], ids?: ReadonlySet<string>): BoardItem[] | null {
  const byId = new Map(items.map((i) => [i.id, i]));
  let changed = false;
  const next = items.map((c) => {
    if (c.kind !== "connector" || isFitted(c) || !canFit(c, byId)) return c;
    if (ids && !(ids.has(c.id) || (ids.has(c.from_id!) && ids.has(c.to_id!)))) return c;
    changed = true;
    const { route: _route, ...style } = c.style;
    return { ...c, style: { ...style, fit: 1 } };
  });
  return changed ? next : null;
}

// ---- finding what is near

interface Index<T extends Box = BoardItem> {
  cells: Map<string, T[]>;
  big: T[];
}
function indexOf<T extends Box>(boxes: T[]): Index<T> {
  const cells = new Map<string, T[]>();
  const big: T[] = [];
  for (const i of boxes) {
    const [x0, x1, y0, y1] = [Math.floor(i.x / CELL), Math.floor((i.x + i.w) / CELL), Math.floor(i.y / CELL), Math.floor((i.y + i.h) / CELL)];
    if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= 36)) {
      big.push(i);
      continue;
    }
    for (let x = x0; x <= x1; x++)
      for (let y = y0; y <= y1; y++) {
        const list = cells.get(`${x}:${y}`);
        if (list) list.push(i);
        else cells.set(`${x}:${y}`, [i]);
      }
  }
  return { cells, big };
}
/** The items that may touch this area. */
function near<T extends Box>(ix: Index<T>, x: number, y: number, w: number, h: number): Set<T> {
  const out = new Set<T>(ix.big);
  const [x0, x1, y0, y1] = [Math.floor(x / CELL), Math.floor((x + w) / CELL), Math.floor(y / CELL), Math.floor((y + h) / CELL)];
  if (!((x1 - x0 + 1) * (y1 - y0 + 1) <= 400)) {
    for (const list of ix.cells.values()) for (const i of list) out.add(i);
    return out;
  }
  for (let cx = x0; cx <= x1; cx++) for (let cy = y0; cy <= y1; cy++) for (const i of ix.cells.get(`${cx}:${cy}`) ?? []) out.add(i);
  return out;
}
/** Does the straight piece p–q (flat or upright) run through the inside of this box, or nearer than `by` outside it? */
function through(p: Point, q: Point, b: Box, by: number): boolean {
  return Math.min(p.x, q.x) < b.x + b.w + by && Math.max(p.x, q.x) > b.x - by && Math.min(p.y, q.y) < b.y + b.h + by && Math.max(p.y, q.y) > b.y - by;
}

// ---- where an arrow leaves a box

/** The point on the outline of a box, on this side, at `t` along it (y for left and right, x for top and bottom). */
export function anchor(b: BoardItem, side: FitSide, t: number): Point {
  const cx = b.x + b.w / 2;
  const cy = b.y + b.h / 2;
  const half = flat(side) ? b.h / 2 : b.w / 2;
  const k = half ? Math.min(1, Math.abs(t - (flat(side) ? cy : cx)) / half) : 0;
  const more = moreShapeOf(b);
  if (more) return sidePoint(b, more, side, t);
  const shape = b.kind === "shape" ? b.style.shape : undefined;
  const depth = shape === "ellipse" ? Math.sqrt(1 - k * k) : shape === "diamond" ? 1 - k : 1;
  return flat(side) ? { x: cx + DIR[side].x * (b.w / 2) * depth, y: t } : { x: t, y: cy + DIR[side].y * (b.h / 2) * depth };
}
const middle = (b: Box, side: FitSide) => (flat(side) ? b.y + b.h / 2 : b.x + b.w / 2);

/** How the corners lie between the two ends: the channel is the piece in the middle. */
interface Plan {
  a: FitSide;
  b: FitSide;
  /** Where the channel runs; null = halfway. */
  at: number | null;
}
/** The corners of a plan from p to q. */
function corners(plan: Plan, p: Point, q: Point): Point[] {
  const { a, b, at } = plan;
  if (flat(a) && flat(b)) {
    const x = at ?? (a === b ? (a === "r" ? Math.max(p.x, q.x) + STUB : Math.min(p.x, q.x) - STUB) : (p.x + q.x) / 2);
    return [p, { x, y: p.y }, { x, y: q.y }, q];
  }
  if (!flat(a) && !flat(b)) {
    const y = at ?? (a === b ? (a === "d" ? Math.max(p.y, q.y) + STUB : Math.min(p.y, q.y) - STUB) : (p.y + q.y) / 2);
    return [p, { x: p.x, y }, { x: q.x, y }, q];
  }
  if (at === null) return [p, flat(a) ? { x: q.x, y: p.y } : { x: p.x, y: q.y }, q];
  // three corners: out, along the channel, and into the other side from a little before it
  return flat(a)
    ? [p, { x: at, y: p.y }, { x: at, y: q.y + DIR[b].y * STUB }, { x: q.x, y: q.y + DIR[b].y * STUB }, q]
    : [p, { x: p.x, y: at }, { x: q.x + DIR[b].x * STUB, y: at }, { x: q.x + DIR[b].x * STUB, y: q.y }, q];
}
/** Corners that are none (two points in one place, three in a line). */
function tidyPoints(points: Point[]): Point[] {
  const out: Point[] = [];
  for (const p of points) {
    const last = out[out.length - 1];
    if (last && Math.abs(last.x - p.x) < 0.05 && Math.abs(last.y - p.y) < 0.05) continue;
    const before = out[out.length - 2];
    if (before && last && ((Math.abs(before.x - last.x) < 0.05 && Math.abs(last.x - p.x) < 0.05) || (Math.abs(before.y - last.y) < 0.05 && Math.abs(last.y - p.y) < 0.05))) out.pop();
    out.push(p);
  }
  return out;
}

/** How bad a route is: through other items worst, then turns, then length. Infinity = it cannot be drawn this way. */
function cost(points: Point[], plan: Plan, a: BoardItem, b: BoardItem, ix: Index, limit: number): number {
  if (points.length < 2) return Infinity;
  const [p0, p1] = [points[0]!, points[1]!];
  const [z0, z1] = [points[points.length - 1]!, points[points.length - 2]!];
  // it leaves its side outwards, and comes into the other one from outside, far enough to show the head
  if ((p1.x - p0.x) * DIR[plan.a].x + (p1.y - p0.y) * DIR[plan.a].y < 10) return Infinity;
  if ((z1.x - z0.x) * DIR[plan.b].x + (z1.y - z0.y) * DIR[plan.b].y < 10) return Infinity;
  let length = 0;
  for (let n = 1; n < points.length; n++) length += Math.abs(points[n]!.x - points[n - 1]!.x) + Math.abs(points[n]!.y - points[n - 1]!.y);
  let score = (points.length - 2) * 40 + length * 0.25;
  for (let n = 1; n < points.length; n++) {
    const [p, q] = [points[n - 1]!, points[n]!];
    if ((n > 1 && through(p, q, a, -1)) || (n < points.length - 1 && through(p, q, b, -1))) return Infinity;
  }
  if (score >= limit) return score;
  for (let n = 1; n < points.length; n++) {
    const [p, q] = [points[n - 1]!, points[n]!];
    for (const o of near(ix, Math.min(p.x, q.x), Math.min(p.y, q.y), Math.abs(q.x - p.x), Math.abs(q.y - p.y))) {
      if (o === a || o === b || !through(p, q, o, 2)) continue;
      if (covers(o, a) || covers(o, b)) continue; // what an end lies on cannot be gone around
      score += 1000;
    }
  }
  return score;
}
const covers = (o: Box, b: Box) => o.x < b.x + b.w && o.x + o.w > b.x && o.y < b.y + b.h && o.y + o.h > b.y;

const SIDES: FitSide[] = ["r", "d", "l", "u"];
/** Are two items in line, so that a straight arrow goes between them? Then where it runs. */
function inLine(a: Box, b: Box, sideways: boolean): number | null {
  const [s, p] = sideways ? (["y", "h"] as const) : (["x", "w"] as const);
  const ca = a[s] + a[p] / 2;
  const cb = b[s] + b[p] / 2;
  return Math.abs(ca - cb) <= Math.max(12, Math.min(a[p], b[p]) / 3) ? (ca + cb) / 2 : null;
}

/** Does the other item lie wholly beyond this side? An arrow rather leaves a box towards where it goes. */
const clear = (of: Box, other: Box, side: FitSide) =>
  side === "r" ? other.x >= of.x + of.w : side === "l" ? other.x + other.w <= of.x : side === "d" ? other.y >= of.y + of.h : other.y + other.h <= of.y;

/** How often whole boards were laid out and single ways chosen (the tests hold the screen to it). */
export const fitCounts = { layouts: 0, chosen: 0 };

/** Routes already chosen: an arrow keeps its way while its items and what stands around them are the same. */
const chosenBefore = new WeakMap<BoardItem, { around: BoardItem[]; plan: Plan | null }>();
const REACH = 240;
function chooseAgain(c: BoardItem, a: BoardItem, b: BoardItem, ix: Index): Plan | null {
  const x = Math.min(a.x, b.x) - REACH;
  const y = Math.min(a.y, b.y) - REACH;
  const around = [a, b, ...near(ix, x, y, Math.max(a.x + a.w, b.x + b.w) + REACH - x, Math.max(a.y + a.h, b.y + b.h) + REACH - y)];
  const was = chosenBefore.get(c);
  if (was && was.around.length === around.length && was.around.every((i, n) => i === around[n])) return was.plan;
  fitCounts.chosen++;
  const plan = choose(a, b, ix);
  chosenBefore.set(c, { around, plan });
  return plan;
}

/** The best way between two items, from the middles of their sides. */
function choose(a: BoardItem, b: BoardItem, ix: Index): Plan | null {
  let best: Plan | null = null;
  let low = Infinity;
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const tryPlan = (plan: Plan) => {
    let ta = middle(a, plan.a);
    let tb = middle(b, plan.b);
    if (flat(plan.a) === flat(plan.b) && plan.a !== plan.b) {
      const t = inLine(a, b, flat(plan.a));
      if (t !== null) ta = tb = t;
    }
    const points = tidyPoints(corners(plan, anchor(a, plan.a, ta), anchor(b, plan.b, tb)));
    // between two sides that face each other across the wider gap, when all else is even
    const lean = (flat(plan.a) ? gapX < gapY : gapY < gapX) ? 8 : 0;
    const score = cost(points, plan, a, b, ix, low) + lean + (clear(a, b, plan.a) ? 0 : 60) + (clear(b, a, plan.b) ? 0 : 60);
    if (score < low - 0.01) {
      low = score;
      best = plan;
    }
  };
  for (const sa of SIDES) for (const sb of SIDES) tryPlan({ a: sa, b: sb, at: null });
  if (low < 1000) return best;
  // something is in the way of every simple route: try channels beside what stands around the two
  const x0 = Math.min(a.x, b.x);
  const y0 = Math.min(a.y, b.y);
  const around = [a, b, ...near(ix, x0, y0, Math.max(a.x + a.w, b.x + b.w) - x0, Math.max(a.y + a.h, b.y + b.h) - y0)];
  const xs = new Set<number>([a.x - STUB, a.x + a.w + STUB]);
  const ys = new Set<number>([a.y - STUB, a.y + a.h + STUB]);
  for (const o of around.slice(0, 14)) {
    xs.add(o.x - AWAY).add(o.x + o.w + AWAY);
    ys.add(o.y - AWAY).add(o.y + o.h + AWAY);
  }
  for (const sa of SIDES) for (const sb of SIDES) for (const at of flat(sa) ? xs : ys) tryPlan({ a: sa, b: sb, at });
  return best;
}

// ---- the whole board

const labelWidth = (t: string) => Math.min(400, t.length * 6.6 + 8);
type Line = Box & { arrow: number };

/** Where the label stands: on a long piece of its line, clear of boxes, of other labels and of other arrows when there is
 *  such a place (else clear of boxes and labels).
 *  The label's words end up just above the returned point. */
function placeLabel(points: Point[], text: string, ix: Index, taken: Box[], lines: Index<Line>, mine: number): Point {
  const w = labelWidth(text);
  const pieces = points.slice(1).map((q, n) => ({ p: points[n]!, q, long: Math.abs(q.x - points[n]!.x) + Math.abs(q.y - points[n]!.y) }));
  pieces.sort((x, y) => y.long - x.long);
  const free = (box: Box) => ![...near(ix, box.x, box.y, box.w, box.h)].some((o) => covers(o, box)) && !taken.some((o) => covers(o, box));
  let first: Point | null = null;
  let second: Point | null = null;
  for (const t of [0.5, 0.3, 0.7, 0.15, 0.85]) {
    for (const { p, q } of pieces) {
      const x = p.x + (q.x - p.x) * t;
      const y = p.y + (q.y - p.y) * t;
      // above a flat piece; on an upright one, or beside it
      const spots = Math.abs(q.y - p.y) < 0.05 ? [{ x, y: y - 1 }] : [{ x, y: y + 10 }, { x: x + w / 2 + 5, y: y + 10 }, { x: x - w / 2 - 5, y: y + 10 }];
      for (const at of spots) {
        first ??= at;
        const box = { x: at.x - w / 2, y: at.y - 18, w, h: 15 };
        if (!free(box)) continue;
        second ??= at;
        if ([...near(lines, box.x, box.y, box.w, box.h)].some((o) => o.arrow !== mine && covers(o, box))) continue;
        taken.push(box);
        return at;
      }
    }
  }
  const at = second ?? first!;
  taken.push({ x: at.x - w / 2, y: at.y - 18, w, h: 15 });
  return at;
}

/** A tree: arrows from one item to others that all lie beyond one side of it share that side's middle and one channel
 *  halfway, so they branch from one trunk. Only where no branch would then run through something. */
function trunks(chosen: { a: BoardItem; b: BoardItem; plan: Plan; trunk?: boolean }[], ix: Index) {
  const from = new Map<BoardItem, typeof chosen>();
  for (const e of chosen) from.set(e.a, [...(from.get(e.a) ?? []), e]);
  for (const [a, list] of from) {
    if (new Set(list.map((e) => e.b)).size < 2) continue;
    /** The room between this side and the nearest of the others. */
    const room = (side: FitSide) =>
      Math.min(...list.map(({ b }) => (side === "r" ? b.x - a.x - a.w : side === "l" ? a.x - b.x - b.w : side === "d" ? b.y - a.y - a.h : a.y - b.y - b.h)));
    for (const side of [...SIDES].sort((x, y) => room(y) - room(x))) {
      const gap = room(side);
      if (gap < 2 * STUB) break;
      const to: FitSide = side === "r" ? "l" : side === "l" ? "r" : side === "d" ? "u" : "d";
      const edge = side === "r" ? a.x + a.w : side === "l" ? a.x : side === "d" ? a.y + a.h : a.y;
      const plan: Plan = { a: side, b: to, at: edge + ((side === "r" || side === "d" ? 1 : -1) * gap) / 2 };
      const clearWay = list.every(({ b }) => cost(tidyPoints(corners(plan, anchor(a, side, middle(a, side)), anchor(b, to, middle(b, to)))), plan, a, b, ix, Infinity) < 1000);
      if (!clearWay) continue;
      for (const e of list) Object.assign(e, { plan, trunk: true });
      break;
    }
  }
}

/** Where these fitted arrows run. Arrows on one side of an item are spread evenly over it. */
function layout(arrows: BoardItem[], byId: ReadonlyMap<string, BoardItem>): Map<string, FitRoute> {
  const boxes: BoardItem[] = [];
  for (const i of byId.values()) if (inTheWay(i)) boxes.push(i);
  const ix = indexOf(boxes);
  const chosen: { c: BoardItem; a: BoardItem; b: BoardItem; plan: Plan; trunk?: boolean }[] = [];
  for (const c of [...arrows].sort((x, y) => (x.id < y.id ? -1 : 1))) {
    const ends = endsOf(c, byId);
    if (!ends) continue;
    const [a, b] = ends;
    const plan = chooseAgain(c, a, b, ix);
    if (!plan) continue;
    chosen.push({ c, a, b, plan });
  }
  trunks(chosen, ix);
  /** item + side → the arrow ends there; the branches of a trunk count as one */
  const sides = new Map<string, { ends: [number, 0 | 1][]; other: number; id: string }[]>();
  const t = chosen.map(({ a, b, plan }): [number, number] => [middle(a, plan.a), middle(b, plan.b)]);
  chosen.forEach(({ c, a, b, plan, trunk }, n) => {
    for (const end of [0, 1] as const) {
      const [item, side, other] = end ? [b, plan.b, a] : [a, plan.a, b];
      const key = `${item.id}|${side}`;
      const list = sides.get(key) ?? [];
      sides.set(key, list);
      const stem = trunk && !end ? list.find((e) => e.id === "") : undefined;
      if (stem) stem.ends.push([n, end]);
      else list.push(trunk && !end ? { ends: [[n, end]], other: middle(item, side), id: "" } : { ends: [[n, end]], other: middle(other, side), id: c.id });
    }
  });
  const alone: [boolean, boolean][] = chosen.map(() => [true, true]);
  for (const [key, list] of sides) {
    if (list.length < 2) {
      for (const [n, end] of list[0]!.ends) if (list[0]!.ends.length > 1) alone[n]![end] = false;
      continue;
    }
    const side = key.slice(-1) as FitSide;
    const item = byId.get(key.slice(0, -2))!;
    const [from, len] = flat(side) ? [item.y, item.h] : [item.x, item.w];
    // in the order of where they go, so that they do not cross
    list.sort((x, y) => x.other - y.other || (x.id < y.id ? -1 : 1));
    list.forEach((e, k) => {
      for (const [n, end] of e.ends) {
        t[n]![end] = from + (len * (k + 1)) / (list.length + 1);
        alone[n]![end] = false;
      }
    });
  }
  const out = new Map<string, FitRoute>();
  const taken: Box[] = [];
  const ways: Point[][] = [];
  chosen.forEach(({ a, b, plan }, n) => {
    let at = t[n]!;
    if (flat(plan.a) === flat(plan.b) && plan.a !== plan.b) {
      // a straight line where it can be one
      const span = (i: Box) => (flat(plan.a) ? [i.y, i.y + i.h] : [i.x, i.x + i.w]) as [number, number];
      const fits = (i: Box, v: number) => v > span(i)[0] + 6 && v < span(i)[1] - 6;
      if (alone[n]![0] && alone[n]![1]) {
        let v = inLine(a, b, flat(plan.a));
        // a diamond is left and entered at its tip: the straight line runs through its middle
        const tip = [a, b].find((i) => i.kind === "shape" && i.style.shape === "diamond");
        if (v !== null && tip && fits(tip === a ? b : a, middle(tip, plan.a))) v = middle(tip, plan.a);
        if (v !== null) at = [v, v];
      } else if (inLine(a, b, flat(plan.a)) !== null) {
        if (alone[n]![0] && fits(a, at[1])) at = [at[1], at[1]];
        else if (alone[n]![1] && fits(b, at[0])) at = [at[0], at[0]];
      }
    }
    ways.push(tidyPoints(corners(plan, anchor(a, plan.a, at[0]), anchor(b, plan.b, at[1]))));
  });
  /** Every piece of every arrow, thin: a label rather does not lie on somebody else's line. */
  const lines = indexOf<Line>(
    chosen.some(({ c }) => c.text)
      ? ways.flatMap((points, arrow) => points.slice(1).map((q, n) => ({ arrow, x: Math.min(q.x, points[n]!.x) - 0.5, y: Math.min(q.y, points[n]!.y) - 0.5, w: Math.abs(q.x - points[n]!.x) + 1, h: Math.abs(q.y - points[n]!.y) + 1 })))
      : [],
  );
  chosen.forEach(({ c }, n) => {
    const points = ways[n]!;
    out.set(c.id, { points, label: c.text ? placeLabel(points, c.text, ix, taken, lines, n) : longestMiddle(points) });
  });
  return out;
}
function longestMiddle(points: Point[]): Point {
  let best = 0;
  let at = points[0]!;
  for (let n = 1; n < points.length; n++) {
    const [p, q] = [points[n - 1]!, points[n]!];
    const long = Math.abs(q.x - p.x) + Math.abs(q.y - p.y);
    if (long > best) [best, at] = [long, { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }];
  }
  return at;
}

/** The last boards worked out: a screen asks once for every arrow, and again from its toolbar. */
const done: { of: BoardItem[]; routes: Map<string, FitRoute> }[] = [];
const seen = new WeakMap<ReadonlyMap<string, BoardItem>, Map<string, FitRoute>>();

/** The routes of all fitted arrows among these items. */
export function fitRoutes(byId: ReadonlyMap<string, BoardItem>): Map<string, FitRoute> {
  let routes = seen.get(byId);
  if (routes) return routes;
  const items = [...byId.values()];
  routes = done.find((d) => d.of.length === items.length && d.of.every((i, n) => i === items[n]))?.routes;
  if (!routes) {
    fitCounts.layouts++;
    routes = layout(items.filter(isFitted), byId);
    done.unshift({ of: items, routes });
    done.length = Math.min(done.length, 3);
  }
  seen.set(byId, routes);
  return routes;
}

/** How a fitted arrow is drawn, or null when it is not between two items (it is then drawn the plain way). */
export function fittedShape(c: BoardItem, byId: ReadonlyMap<string, BoardItem>): ArrowShape | null {
  if (!endsOf(c, byId)) return null;
  // one that is not on the board yet (being drawn, or an end on its way) is routed on its own
  const route = (byId.get(c.id) === c ? fitRoutes(byId) : layout([c], byId)).get(c.id);
  if (!route) return null;
  const { points, label } = route;
  return { from: points[0]!, to: points[points.length - 1]!, mid: label, d: rounded(points), straight: false };
}
