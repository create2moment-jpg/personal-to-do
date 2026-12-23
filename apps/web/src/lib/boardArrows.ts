/** Arrows on a board: where they run, how they look, ends that are on no item, and linked copies (no React).
 *  Everything beyond `end` is optional: an arrow without it is the straight grey line it always was. */
import { type Box, type BoardItem, center, DEFAULT_SIZE, edgePoint, isBox, MAX_COORD, newId, textLook } from "./board";
import { fittedShape, rounded } from "./boardFit";
import { moreShapeOf, rayPoint, sidePoint } from "./boardShapes";

export type Point = { x: number; y: number };
export type End = "from" | "to";
export type Side = "left" | "right" | "up" | "down";
export const ROUTES = ["straight", "elbow", "curved"] as const;
export const WIDTHS = [
  [2, "Thin"],
  [3, "Medium"],
  [5, "Thick"],
] as const;

/** Line colours that can be seen on the light and on the dark board (at least 3:1, see the test). */
export const LINE_COLORS: Record<string, string> = {
  red: "#DC3B3B",
  orange: "#C2650C",
  green: "#1F8F4A",
  blue: "#2F74E0",
  purple: "#9A4FE0",
  pink: "#D63384",
};

const AT = { from: "fromAt", to: "toAt" } as const;
const idOf = (c: BoardItem, end: End) => (end === "from" ? c.from_id : c.to_id);
/** The place of an end that is on no item (kept from the arrow's own x and y), or null. */
export function loosePoint(c: BoardItem, end: End): Point | null {
  if (idOf(c, end)) return null;
  const at = c.style[AT[end]];
  return Array.isArray(at) && at.length === 2 && at.every((v) => typeof v === "number" && Math.abs(v) <= 2 * MAX_COORD) ? { x: c.x + (at[0] as number), y: c.y + (at[1] as number) } : null;
}
export const isLoose = (c: BoardItem) => c.kind === "connector" && (!!loosePoint(c, "from") || !!loosePoint(c, "to"));
/** What to store for a loose end at a point of the board. */
export function looseEnd(c: { x: number; y: number }, p: Point): [number, number] {
  const r = (v: number, o: number) => Math.round((Math.max(-MAX_COORD, Math.min(MAX_COORD, v)) - o) * 10) / 10;
  return [r(p.x, c.x), r(p.y, c.y)];
}
/** Each end is on an item that is there, or on none. */
export const holds = (c: BoardItem, has: (id: string) => boolean) => (["from", "to"] as const).every((e) => !idOf(c, e) || has(idOf(c, e)!));

/** An end that is on no item and whose place cannot be read (a newer version, a damaged value). */
const isLost = (c: BoardItem, end: End) => !idOf(c, end) && !loosePoint(c, end);

/** The box an end is on; a loose end is a box without a size. One without a readable place is drawn a little beside the other end. */
function endBox(c: BoardItem, end: End, byId: ReadonlyMap<string, BoardItem>): Box | null {
  const id = idOf(c, end);
  if (id) return byId.get(id) ?? null;
  const p = loosePoint(c, end);
  if (p) return { ...p, w: 0, h: 0 };
  if (end === "from") {
    const to = c.to_id ? byId.get(c.to_id) : null;
    const at = to ? { x: to.x, y: to.y + to.h / 2 } : loosePoint(c, "to");
    return at ? { x: at.x - 120, y: at.y, w: 0, h: 0 } : { x: c.x, y: c.y, w: 0, h: 0 };
  }
  const from = endBox(c, "from", byId);
  return from && { x: from.x + from.w + 120, y: from.y + from.h / 2, w: 0, h: 0 };
}
/** An arrow that is about to be saved: an end whose place cannot be read gets the place where it is drawn. */
export function mendArrow(c: BoardItem, byId: ReadonlyMap<string, BoardItem>): BoardItem {
  if (c.kind !== "connector" || !(isLost(c, "from") || isLost(c, "to"))) return c;
  const s = arrowShape(c, byId);
  if (!s) return c;
  const style = { ...c.style };
  for (const e of ["from", "to"] as const) if (isLost(c, e)) style[AT[e]] = looseEnd(c, s[e]);
  return { ...c, style };
}

export interface ArrowShape {
  from: Point;
  to: Point;
  /** Where the label stands (just above this point). */
  mid: Point;
  /** The line as an SVG path; a straight one is just from → to. */
  d: string;
  straight: boolean;
}
const pt = (p: Point) => `${Math.round(p.x * 10) / 10},${Math.round(p.y * 10) / 10}`;

/** The two sides that face each other, for routes that leave an item at the middle of a side. */
function facing(a: Box, b: Box): { p: Point; q: Point; across: boolean } {
  const ca = center(a);
  const cb = center(b);
  const gapX = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const gapY = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  const across = gapX >= gapY;
  const sx = cb.x >= ca.x ? 1 : -1;
  const sy = cb.y >= ca.y ? 1 : -1;
  return across
    ? { across, p: { x: ca.x + (sx * a.w) / 2, y: ca.y }, q: { x: cb.x - (sx * b.w) / 2, y: cb.y } }
    : { across, p: { x: ca.x, y: ca.y + (sy * a.h) / 2 }, q: { x: cb.x, y: cb.y - (sy * b.h) / 2 } };
}

/** The shape of an end that is on one of the newer shapes: the line ends on its outline, not on its box. */
const shapeAt = (b: Box) => ("kind" in b ? moreShapeOf(b as BoardItem) : null);
/** Where a straight line towards (tx, ty) leaves what an end is on. */
function leaves(b: Box, tx: number, ty: number): Point {
  const shape = shapeAt(b);
  return shape ? rayPoint(b, shape, tx, ty) : edgePoint(b, tx, ty);
}

/** Where an arrow runs, or null when an end has nowhere to go. */
export function arrowShape(c: BoardItem, byId: ReadonlyMap<string, BoardItem>): ArrowShape | null {
  const a = endBox(c, "from", byId);
  const b = endBox(c, "to", byId);
  if (!a || !b) return null;
  if (c.style.fit) {
    const fitted = fittedShape(c, byId);
    if (fitted) return fitted;
  }
  const half = (p: Point, q: Point) => ({ x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 });
  if (c.style.route !== "elbow" && c.style.route !== "curved") {
    const from = leaves(a, center(b).x, center(b).y);
    const to = leaves(b, center(a).x, center(a).y);
    return { from, to, mid: half(from, to), d: `M${from.x},${from.y} L${to.x},${to.y}`, straight: true };
  }
  let { p, q, across } = facing(a, b);
  const [sa, sb] = [shapeAt(a), shapeAt(b)];
  // on the same level or in the same column as before, moved onto the outline
  if (sa) p = sidePoint(a, sa, across ? (q.x >= p.x ? "r" : "l") : q.y >= p.y ? "d" : "u", across ? p.y : p.x);
  if (sb) q = sidePoint(b, sb, across ? (p.x >= q.x ? "r" : "l") : p.y >= q.y ? "d" : "u", across ? q.y : q.x);
  const mid = half(p, q);
  if (c.style.route === "elbow") {
    const turn = across ? [{ x: mid.x, y: p.y }, { x: mid.x, y: q.y }] : [{ x: p.x, y: mid.y }, { x: q.x, y: mid.y }];
    return { from: p, to: q, mid, d: rounded([p, ...turn, q]), straight: false };
  }
  const along = across ? q.x - p.x : q.y - p.y;
  const pull = Math.sign(along || 1) * Math.max(Math.abs(along) / 2, Math.min(60, Math.hypot(q.x - p.x, q.y - p.y) / 2));
  const c1 = across ? { x: p.x + pull, y: p.y } : { x: p.x, y: p.y + pull };
  const c2 = across ? { x: q.x - pull, y: q.y } : { x: q.x, y: q.y - pull };
  return { from: p, to: q, mid, d: `M${pt(p)} C${pt(c1)} ${pt(c2)} ${pt(q)}`, straight: false };
}

export interface ArrowLook {
  width: number;
  /** A line colour, or null for the usual grey. */
  color: string | null;
  /** The name its arrowhead goes by ("" for the usual one). */
  key: string;
  dash: string | undefined;
  start: boolean;
  end: boolean;
}
/** How an arrow is drawn. What this version does not know is drawn the plain way (and stays stored). */
export function arrowLook(c: BoardItem): ArrowLook {
  const s = c.style;
  const width = typeof s.stroke === "number" && s.stroke >= 1 && s.stroke <= 20 ? s.stroke : 2;
  const name = typeof s.lineColor === "string" ? s.lineColor : "";
  const hex = Object.hasOwn(LINE_COLORS, name) ? LINE_COLORS[name]! : /^#[0-9a-f]{6}$/i.test(name) ? name : null;
  return { width, color: hex, key: hex || width !== 2 ? `${hex ? name.replace("#", "") : "gray"}-${width}` : "", dash: s.line === "dashed" ? `${width * 4} ${width * 3}` : undefined, start: s.start === "arrow", end: s.end !== "none" };
}

/** The arrowheads in use besides the usual one. An arrowhead is as wide as `scale` times its line's width allows: on a thick line
 *  it grows less than the line does, or it would cover a short arrow. */
export function arrowHeads(links: BoardItem[]): { key: string; color: string | null; scale: number }[] {
  const out = new Map<string, { key: string; color: string | null; scale: number }>();
  for (const c of links) {
    const l = arrowLook(c);
    if (l.key && (l.start || l.end)) out.set(l.key, { key: l.key, color: l.color, scale: Math.round((0.4 + 1.2 / l.width) * 100) / 100 });
  }
  return [...out.values()];
}

/** Arrows to copy: an end whose item is not copied along becomes a loose end where it is now. */
export function freezeArrows(chosen: BoardItem[], all: BoardItem[]): BoardItem[] {
  const ids = new Set(chosen.filter(isBox).map((i) => i.id));
  const byId = new Map(all.map((i) => [i.id, i]));
  return chosen.map((c) => {
    if (c.kind !== "connector") return c;
    const s = arrowShape(c, byId);
    const loosen = (["from", "to"] as const).filter((e) => (idOf(c, e) ? !ids.has(idOf(c, e)!) : isLost(c, e)));
    if (!s || !loosen.length) return c;
    const next = { ...c, style: { ...c.style } };
    for (const e of loosen) {
      next[e === "from" ? "from_id" : "to_id"] = null;
      next.style[AT[e]] = looseEnd(c, s[e]);
    }
    return next;
  });
}

/** The arrow with one end put on an item (a string) or left at a point of the board. */
export function moveEnd(c: BoardItem, end: End, target: string | Point): BoardItem {
  const { [AT[end]]: _old, ...style } = c.style;
  const key = end === "from" ? "from_id" : "to_id";
  if (typeof target === "string") return { ...c, [key]: target, style };
  return { ...c, [key]: null, style: { ...style, [AT[end]]: looseEnd(c, target) } };
}

/** A new arrow between two items or points. */
export function newArrow(from: string | Point, to: string | Point, z: number): BoardItem {
  const at = typeof from !== "string" ? from : typeof to !== "string" ? to : { x: 0, y: 0 };
  const c: BoardItem = { id: newId(), kind: "connector", x: Math.round(at.x), y: Math.round(at.y), w: 0, h: 0, z, text: "", color: null, style: { end: "arrow" }, ref_type: null, ref_id: null, from_id: null, to_id: null };
  return moveEnd(moveEnd(c, "from", from), "to", to);
}

const GAP = 80;
/** Click on a dot: an empty item like this one on that side, joined by an arrow. Next to words it looks the same; next to
 *  anything else (a card, a picture, a frame) it is a new sticky. It goes where there is room. */
export function linkedCopy(items: BoardItem[], id: string, side: Side): { items: BoardItem[]; id: string } | null {
  const a = items.find((i) => i.id === id);
  if (!a || !isBox(a)) return null;
  const words = a.kind === "sticky" || a.kind === "shape" || a.kind === "text";
  const [w, h] = words ? [a.w, a.h] : DEFAULT_SIZE.sticky;
  const flat = side === "left" || side === "right";
  let x = side === "right" ? a.x + a.w + GAP : side === "left" ? a.x - GAP - w : a.x + (a.w - w) / 2;
  let y = side === "down" ? a.y + a.h + GAP : side === "up" ? a.y - GAP - h : a.y + (a.h - h) / 2;
  const taken = () => items.some((i) => isBox(i) && i.kind !== "frame" && i.x < x + w && i.x + i.w > x && i.y < y + h && i.y + i.h > y);
  for (let n = 0; n < 100 && taken(); n++) {
    if (flat) y += h + 24;
    else x += w + 24;
  }
  const style: BoardItem["style"] = {};
  if (words && a.style.shape) style.shape = a.style.shape;
  if (words && a.style.shape === "icon") Object.assign(style, { icon: a.style.icon, ...(a.style.lineColor && { lineColor: a.style.lineColor }) });
  if (words) Object.assign(style, textLook(a));
  const z = Math.max(0, ...items.map((i) => i.z)) + 1;
  const copy: BoardItem = { id: newId(), kind: words ? a.kind : "sticky", x, y, w, h, z, text: "", color: words ? a.color : "yellow", style, ref_type: null, ref_id: null, from_id: null, to_id: null };
  return { items: [...items, copy, newArrow(id, copy.id, z + 1)], id: copy.id };
}
