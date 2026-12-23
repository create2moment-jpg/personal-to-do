/** Pens (no React): which pen is in the hand, how a stroke is drawn, what an eraser touches and when a held stroke
 *  becomes a straight line. A stroke is an item of kind "drawing"; one made before has none of `smooth`, `pen` and
 *  `press` in its style and is drawn exactly as it always was. */
import { type BoardItem, newId, simplifyStroke, strokeToItem } from "./board";

export type PenKind = "pen" | "marker" | "eraser";
export const PEN_WIDTHS = [
  [2, "Thin pen"],
  [3, "Medium pen"],
  [6, "Thick pen"],
] as const;
export const MARKER_WIDTH = 18;
export const INK = "#3b3b45";
export const PEN_COLORS = [INK, "#d93f3f", "#2f7de1", "#2f9e60", "#db7a1f"];
export const MARKER_COLORS = ["#ffd60a", "#4cd964", "#ff6fae", "#4fb2ff", "#ff9f0a"];

export interface Pen {
  kind: PenKind;
  /** The pen's width; the marker has one width. */
  width: number;
  color: string;
  marker: string;
}
const DEFAULT: Pen = { kind: "pen", width: 3, color: INK, marker: MARKER_COLORS[0]! };
const KEY = "ppos-board-pen";

export function parsePen(raw: string | null): Pen {
  try {
    const v = JSON.parse(raw ?? "{}") as Partial<Pen>;
    return {
      kind: v.kind === "marker" ? "marker" : "pen",
      width: PEN_WIDTHS.some(([w]) => w === v.width) ? v.width! : DEFAULT.width,
      color: PEN_COLORS.includes(v.color!) ? v.color! : DEFAULT.color,
      marker: MARKER_COLORS.includes(v.marker!) ? v.marker! : DEFAULT.marker,
    };
  } catch {
    return DEFAULT;
  }
}
let held: Pen | null = null;
const listeners = new Set<() => void>();
export function pen(): Pen {
  if (held) return held;
  try {
    return (held = parsePen(localStorage.getItem(KEY)));
  } catch {
    return (held = DEFAULT);
  }
}
/** The last pen is remembered; the eraser is not (the next time P gives a pen). */
export function setPen(patch: Partial<Pen>): void {
  held = { ...pen(), ...patch };
  try {
    if (held.kind !== "eraser") localStorage.setItem(KEY, JSON.stringify(held));
  } catch {
    /* storage may be blocked */
  }
  listeners.forEach((f) => f());
}
export const subscribePen = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

// ---- strokes

export type Dot = { x: number; y: number; /** How hard the pen pressed, 0 to 1; only from a real pen. */ p?: number };

export const isMarker = (i: Pick<BoardItem, "style">) => i.style.pen === "marker";
const isNew = (i: Pick<BoardItem, "style">) => !!(i.style.smooth || i.style.pen || i.style.press);

/** The points of a stroke where they are on the board (a stroke that was resized is scaled). */
export function dotsOf(i: Pick<BoardItem, "x" | "y" | "w" | "h" | "text" | "style">, dx = i.x, dy = i.y): Dot[] {
  const sx = i.w / (i.style.vw || i.w || 1);
  const sy = i.h / (i.style.vh || i.h || 1);
  const press = typeof i.style.press === "string" ? i.style.press : "";
  const pairs = i.text.split(" ");
  return pairs.flatMap((pair, n) => {
    const [x, y] = pair.split(",").map(Number);
    if (!Number.isFinite(x) || !Number.isFinite(y)) return [];
    // thinned after it was drawn (a text that was too long): the pressure no longer fits and is left out
    return [{ x: dx + x! * sx, y: dy + y! * sy, ...(press.length === pairs.length && { p: Number(press[n]) / 9 }) }];
  });
}

const r1 = (v: number) => Math.round(v * 10) / 10;
const at = (p: Dot) => `${r1(p.x)},${r1(p.y)}`;

/** A line through the points with its turns rounded: a gentle one all the way, a sharp corner only a little. */
export function smoothPath(points: Dot[]): string {
  if (points.length < 2) return "";
  let d = `M${at(points[0]!)}`;
  for (let n = 1; n < points.length - 1; n++) {
    const [a, v, b] = [points[n - 1]!, points[n]!, points[n + 1]!];
    const inner = Math.hypot(v.x - a.x, v.y - a.y) || 1;
    const outer = Math.hypot(b.x - v.x, b.y - v.y) || 1;
    const turn = ((v.x - a.x) * (b.x - v.x) + (v.y - a.y) * (b.y - v.y)) / (inner * outer);
    const most = turn > 0.6 ? Infinity : 4;
    const [i, o] = [Math.min(inner / 2, most) / inner, Math.min(outer / 2, most) / outer];
    d += `L${at({ x: v.x - (v.x - a.x) * i, y: v.y - (v.y - a.y) * i })}Q${at(v)} ${at({ x: v.x + (b.x - v.x) * o, y: v.y + (b.y - v.y) * o })}`;
  }
  return `${d}L${at(points[points.length - 1]!)}`;
}

/** A line whose width follows the pressure, as an area to fill: a disc at each point and a quad between them, all wound
 *  the same way. Kept subtle: from 0.7 to 1.3 of the pen's width. */
export function pressedPath(points: Dot[], width: number): string {
  const radius = (p: Dot) => (width / 2) * (0.7 + 0.6 * (p.p ?? 0.5));
  let d = "";
  points.forEach((p, n) => {
    const r = r1(radius(p));
    d += `M${r1(p.x - r)},${r1(p.y)}a${r},${r} 0 1 0 ${2 * r},0a${r},${r} 0 1 0 ${-2 * r},0Z`;
    const q = points[n + 1];
    if (!q) return;
    const len = Math.hypot(q.x - p.x, q.y - p.y);
    if (!len) return;
    const [nx, ny] = [-(q.y - p.y) / len, (q.x - p.x) / len];
    const [a, b] = [radius(p), radius(q)];
    d += `M${at({ x: p.x + nx * a, y: p.y + ny * a })}L${at({ x: q.x + nx * b, y: q.y + ny * b })}L${at({ x: q.x - nx * b, y: q.y - ny * b })}L${at({ x: p.x - nx * a, y: p.y - ny * a })}Z`;
  });
  return d;
}

export interface StrokeArt {
  d: string;
  /** The path is an area (a pressed line), not a line of this width. */
  area: boolean;
  width: number;
  color: string;
  marker: boolean;
}
/** How a stroke made with these pens is drawn, from (dx, dy); null for a stroke from before (drawn as it was). */
export function strokeArt(i: BoardItem, dx = i.x, dy = i.y): StrokeArt | null {
  if (!isNew(i)) return null;
  const points = dotsOf(i, dx, dy);
  const width = typeof i.style.stroke === "number" ? i.style.stroke : 3;
  const area = !isMarker(i) && points.some((p) => p.p !== undefined);
  return { d: area ? pressedPath(points, width) : smoothPath(points), area, width, color: i.color ?? INK, marker: isMarker(i) };
}
/** The stroke as an SVG element for the exports. A marker multiplies, so words under it stay dark. */
export function strokeSvg(i: BoardItem): string | null {
  const art = strokeArt(i);
  if (!art) return null;
  const color = /^#[0-9a-f]{6}$|^[a-z]{3,12}$/i.test(art.color) ? art.color : INK;
  if (art.area) return `<path d="${art.d}" fill="${color}"/>`;
  return `<path d="${art.d}" fill="none" stroke="${color}" stroke-width="${art.width}" stroke-linecap="round" stroke-linejoin="round"${art.marker ? ' stroke-opacity="0.45" style="mix-blend-mode:multiply"' : ""}/>`;
}

/** A finished stroke as a new item; null for a mere dot. `zoom`: how closely it was drawn. */
export function strokeItem(points: Dot[], using: Pen, zoom: number, z: number): BoardItem | null {
  if (points.length < 2) return null;
  const kept = simplifyStroke(points, 400, 0.8 / zoom);
  const s = strokeToItem(kept);
  const marker = using.kind === "marker";
  const press = !marker && kept.some((p) => p.p !== undefined) ? kept.map((p) => Math.round(Math.max(0, Math.min(1, p.p ?? 0.5)) * 9)).join("") : "";
  return {
    id: newId(), kind: "drawing", ...s, z, color: marker ? using.marker : using.color,
    style: { vw: s.w, vh: s.h, stroke: marker ? MARKER_WIDTH : using.width, smooth: 1, ...(marker && { pen: "marker" }), ...(press && { press }) },
    ref_type: null, ref_id: null, from_id: null, to_id: null,
  };
}

/** Is this stroke, held still at its end, meant as a straight line? Only when it already is nearly one (writing and
 *  drawing with a pause stay as they were). Sizes are in board units at `zoom`. */
export function nearlyStraight(points: Dot[], zoom: number): boolean {
  if (points.length < 3) return false;
  const [a, b] = [points[0]!, points[points.length - 1]!];
  const long = Math.hypot(b.x - a.x, b.y - a.y);
  if (long * zoom < 40) return false;
  const most = Math.max(6 / zoom, long * 0.07);
  return points.every((p) => Math.abs((b.y - a.y) * p.x - (b.x - a.x) * p.y + b.x * a.y - b.y * a.x) / long <= most);
}

// ---- the eraser

const toSegment = (p: Dot, a: Dot, b: Dot) => {
  const [dx, dy] = [b.x - a.x, b.y - a.y];
  const t = Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
  return Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy);
};
const side = (a: Dot, b: Dot, c: Dot) => Math.sign((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x));
/** The distance between the pieces a–b and c–d. */
const apart = (a: Dot, b: Dot, c: Dot, d: Dot) =>
  side(a, b, c) * side(a, b, d) < 0 && side(c, d, a) * side(c, d, b) < 0 ? 0 : Math.min(toSegment(a, c, d), toSegment(b, c, d), toSegment(c, a, b), toSegment(d, a, b));

const cache = new WeakMap<BoardItem, Dot[]>();
/** The strokes that the eraser's way from `a` to `b` touches, among those not pinned. */
export function touched(items: BoardItem[], a: Dot, b: Dot, reach: number): string[] {
  const out: string[] = [];
  for (const i of items) {
    if (i.kind !== "drawing" || i.style.pinned) continue;
    const r = reach + (i.style.stroke ?? 3) / 2;
    if (Math.max(a.x, b.x) < i.x - r || Math.min(a.x, b.x) > i.x + i.w + r || Math.max(a.y, b.y) < i.y - r || Math.min(a.y, b.y) > i.y + i.h + r) continue;
    let points = cache.get(i);
    if (!points) cache.set(i, (points = dotsOf(i)));
    if (points.some((p, n) => apart(a, b, p, points[n + 1] ?? p) <= r)) out.push(i.id);
  }
  return out;
}
