/** The shapes of block diagrams besides rectangle, ellipse and diamond (no React): one geometry for the canvas, the
 *  exports, the previews and the places where arrows dock. Also where the words and a small icon go inside a shape. */
import type { BoardItem } from "./board";

export const MORE_SHAPES = [
  ["cylinder", "Database"],
  ["cloud", "Cloud"],
  ["person", "Person"],
  ["document", "Document"],
  ["hexagon", "Hexagon"],
  ["parallelogram", "Parallelogram"],
  ["triangle", "Triangle"],
  ["callout", "Callout"],
] as const;
export type MoreShape = (typeof MORE_SHAPES)[number][0];
/** "icon": an icon on its own, its words below it. A name from a newer version is drawn as a rectangle and kept. */
export type ShapeName = "rect" | "ellipse" | "diamond" | "icon" | MoreShape;
export const ALL_SHAPES = [["rect", "Rectangle"], ["ellipse", "Ellipse"], ["diamond", "Diamond"], ...MORE_SHAPES] as const;

export const isMoreShape = (s: unknown): s is MoreShape => MORE_SHAPES.some(([id]) => id === s);
export const moreShapeOf = (i: Pick<BoardItem, "kind" | "style">): MoreShape | null => (i.kind === "shape" && isMoreShape(i.style.shape) ? i.style.shape : null);
export const isIconItem = (i: Pick<BoardItem, "kind" | "style">) => i.kind === "shape" && i.style.shape === "icon";

const SIZES: Partial<Record<ShapeName, [number, number]>> = { cylinder: [140, 120], cloud: [180, 120], person: [120, 150], triangle: [150, 130], callout: [180, 120] };
export const shapeSize = (s: ShapeName): [number, number] => SIZES[s] ?? [180, 110];

let last: ShapeName = "rect";
/** The shape the Shape tool places next: the one chosen last. */
export const lastShape = () => last;
export const setLastShape = (s: ShapeName) => void (last = s);

// ---- outlines, in the item's own pixels

type Seg = ["M" | "L", number, number] | ["C", number, number, number, number, number, number] | ["Z"];
const K = 0.5523; // a quarter circle as one cubic

function ellipse(cx: number, cy: number, rx: number, ry: number): Seg[] {
  const kx = rx * K;
  const ky = ry * K;
  return [["M", cx - rx, cy], ["C", cx - rx, cy - ky, cx - kx, cy - ry, cx, cy - ry], ["C", cx + kx, cy - ry, cx + rx, cy - ky, cx + rx, cy], ["C", cx + rx, cy + ky, cx + kx, cy + ry, cx, cy + ry], ["C", cx - kx, cy + ry, cx - rx, cy + ky, cx - rx, cy], ["Z"]];
}
const polygon = (...p: [number, number][]): Seg[] => [...p.map(([x, y], n): Seg => [n ? "L" : "M", x, y]), ["Z"]];

const cap = (h: number) => Math.min(18, h * 0.14); // the height of half the cylinder's lid
const skew = (w: number, h: number) => Math.min(w * 0.22, h * 0.45);
const head = (w: number, h: number) => Math.min(w * 0.22, h * 0.2);

/** The closed outline (arrows dock on it) and what is drawn over it (the front of a cylinder's lid). */
function segments(shape: MoreShape, w: number, h: number): { outline: Seg[]; over?: Seg[] } {
  switch (shape) {
    case "cylinder": {
      const r = cap(h);
      const x = w / 2;
      const [kx, ky] = [x * K, r * K];
      return {
        outline: [["M", 0, r], ["C", 0, r - ky, x - kx, 0, x, 0], ["C", x + kx, 0, w, r - ky, w, r], ["L", w, h - r], ["C", w, h - r + ky, x + kx, h, x, h], ["C", x - kx, h, 0, h - r + ky, 0, h - r], ["Z"]],
        over: [["M", 0, r], ["C", 0, r + ky, x - kx, 2 * r, x, 2 * r], ["C", x + kx, 2 * r, w, r + ky, w, r]],
      };
    }
    case "cloud": {
      const p = (x: number, y: number): [number, number] => [x * w, y * h];
      const c = (a: number, b: number, d: number, e: number, f: number, g: number): Seg => ["C", ...p(a, b), ...p(d, e), ...p(f, g)];
      return {
        outline: [["M", ...p(0.2, 0.9)], c(0.02, 0.92, -0.05, 0.55, 0.14, 0.48), c(0.08, 0.22, 0.3, 0.08, 0.42, 0.22), c(0.5, -0.04, 0.8, -0.02, 0.8, 0.28), c(1.02, 0.24, 1.08, 0.66, 0.87, 0.71), c(0.94, 0.94, 0.7, 1.05, 0.6, 0.9), c(0.5, 1.05, 0.28, 1.04, 0.2, 0.9), ["Z"]],
      };
    }
    case "person": {
      const r = head(w, h);
      const top = 2 * r + h * 0.04;
      const round = Math.min(w / 2, (h - top) * 0.6);
      return {
        outline: [...ellipse(w / 2, r, r, r), ["M", 0, h], ["L", 0, top + round], ["C", 0, top + round * (1 - K), round * (1 - K), top, round, top], ["L", w - round, top], ["C", w - round * (1 - K), top, w, top + round * (1 - K), w, top + round], ["L", w, h], ["Z"]],
      };
    }
    case "document":
      return { outline: [["M", 0, 0], ["L", w, 0], ["L", w, h * 0.88], ["C", w * 0.75, h * 0.74, w * 0.62, h * 0.82, w * 0.5, h * 0.9], ["C", w * 0.35, h * 1.01, w * 0.18, h * 1.02, 0, h * 0.9], ["Z"]] };
    case "hexagon": {
      const d = Math.min(w * 0.22, h / 2);
      return { outline: polygon([d, 0], [w - d, 0], [w, h / 2], [w - d, h], [d, h], [0, h / 2]) };
    }
    case "parallelogram": {
      const d = skew(w, h);
      return { outline: polygon([d, 0], [w, 0], [w - d, h], [0, h]) };
    }
    case "triangle":
      return { outline: polygon([w / 2, 0], [w, h], [0, h]) };
    case "callout": {
      const b = h * 0.78;
      const r = Math.min(10, w / 8, b / 4);
      const q = r * (1 - K);
      return {
        outline: [["M", r, 0], ["L", w - r, 0], ["C", w - q, 0, w, q, w, r], ["L", w, b - r], ["C", w, b - q, w - q, b, w - r, b], ["L", w * 0.42, b], ["L", w * 0.16, h], ["L", w * 0.22, b], ["L", r, b], ["C", q, b, 0, b - q, 0, b - r], ["L", 0, r], ["C", 0, q, q, 0, r, 0], ["Z"]],
      };
    }
  }
}

const n2 = (v: number) => Math.round(v * 100) / 100;
const pathOf = (s: Seg[], dx: number, dy: number) => s.map(([cmd, ...v]) => `${cmd}${v.map((a, k) => n2((a as number) + (k % 2 ? dy : dx))).join(" ")}`).join("");

/** SVG path data of a shape's outline and of the lines over it, with its top left corner at (dx, dy). */
export function outlinePaths(shape: MoreShape, w: number, h: number, dx = 0, dy = 0): { d: string; over?: string } {
  const s = segments(shape, w, h);
  return { d: pathOf(s.outline, dx, dy), ...(s.over && { over: pathOf(s.over, dx, dy) }) };
}

// ---- where arrows dock

type Pt = [number, number];
/** The outline as straight pieces; a curve in twelve steps. */
function pieces(shape: MoreShape, w: number, h: number): [Pt, Pt][] {
  const out: [Pt, Pt][] = [];
  let at: Pt = [0, 0];
  let start: Pt = at;
  const to = (p: Pt) => {
    out.push([at, p]);
    at = p;
  };
  for (const s of segments(shape, w, h).outline) {
    if (s[0] === "M") at = start = [s[1], s[2]];
    else if (s[0] === "L") to([s[1], s[2]]);
    else if (s[0] === "Z") to(start);
    else {
      const a = at;
      const [, x1, y1, x2, y2, x, y] = s as ["C", number, number, number, number, number, number];
      for (let k = 1; k <= 12; k++) {
        const t = k / 12;
        const u = 1 - t;
        to([u * u * u * a[0] + 3 * u * u * t * x1 + 3 * u * t * t * x2 + t * t * t * x, u * u * u * a[1] + 3 * u * u * t * y1 + 3 * u * t * t * y2 + t * t * t * y]);
      }
    }
  }
  return out;
}

type At = { x: number; y: number; w: number; h: number };

/** Where a level or upright line coming from this side first meets the shape; `t` is y for left and right, x otherwise. */
export function sidePoint(b: At, shape: MoreShape, side: "l" | "r" | "u" | "d", t: number): { x: number; y: number } {
  const level = side === "l" || side === "r";
  const [along, across] = level ? [1, 0] : [0, 1];
  const all = pieces(shape, b.w, b.h);
  const values = all.map(([p]) => p[along]!);
  const v = Math.max(Math.min(...values), Math.min(Math.max(...values), t - (level ? b.y : b.x)));
  const hits = all.flatMap(([p, q]) => {
    if ((p[along]! - v) * (q[along]! - v) > 0) return [];
    if (p[along] === q[along]) return [p[across]!, q[across]!];
    return [p[across]! + ((v - p[along]!) / (q[along]! - p[along]!)) * (q[across]! - p[across]!)];
  });
  const hit = side === "l" || side === "u" ? Math.min(...hits) : Math.max(...hits);
  const size = level ? b.w : b.h;
  const edge = Number.isFinite(hit) ? hit : side === "l" || side === "u" ? 0 : size;
  return level ? { x: b.x + edge, y: t } : { x: t, y: b.y + edge };
}

/** Where the line from the shape's middle towards (tx, ty) leaves it for the last time. */
export function rayPoint(b: At, shape: MoreShape, tx: number, ty: number): { x: number; y: number } {
  const c: Pt = [b.w / 2, b.h / 2];
  const d: Pt = [tx - b.x - c[0], ty - b.y - c[1]];
  let far = 0;
  for (const [p, q] of pieces(shape, b.w, b.h)) {
    const e: Pt = [q[0] - p[0], q[1] - p[1]];
    const det = d[1] * e[0] - d[0] * e[1];
    if (!det) continue;
    const s = (d[0] * (p[1] - c[1]) - d[1] * (p[0] - c[0])) / det;
    const k = (e[0] * (p[1] - c[1]) - e[1] * (p[0] - c[0])) / det;
    if (s >= -1e-9 && s <= 1 + 1e-9 && k > far) far = k;
  }
  return { x: b.x + c[0] + d[0] * far, y: b.y + c[1] + d[1] * far };
}

// ---- the room inside

type Shaped = Pick<BoardItem, "kind" | "w" | "h" | "style">;
/** The part of the item that words and a small icon share, from its top left corner. */
function inner(i: Shaped, shape: MoreShape): At {
  const { w, h } = i;
  switch (shape) {
    case "cylinder":
      return { x: 0, y: 2 * cap(h), w, h: h - 3 * cap(h) };
    case "cloud":
      return { x: w * 0.14, y: h * 0.24, w: w * 0.72, h: h * 0.62 };
    case "person": {
      const top = 2 * head(w, h) + h * 0.08;
      return { x: 0, y: top, w, h: h - top };
    }
    case "document":
      return { x: 0, y: 0, w, h: h * 0.82 };
    case "hexagon":
      return { x: w * 0.12, y: 0, w: w * 0.76, h };
    case "parallelogram":
      return { x: skew(w, h) * 0.8, y: 0, w: w - skew(w, h) * 1.6, h };
    case "triangle":
      return { x: w * 0.2, y: h * 0.45, w: w * 0.6, h: h * 0.53 };
    case "callout":
      return { x: 0, y: 0, w, h: h * 0.78 };
  }
}

const labelRoom = (h: number) => Math.min(44, Math.max(22, h * 0.26));
/** An icon's side, inside a shape whose room is this big. */
const small = (room: At) => Math.round(Math.max(12, Math.min(32, room.h * 0.45, room.w * 0.6)));

/** How far below the room's top the icon stands: above the middle when the shape is tall enough. */
const above = (room: At) => Math.max(3, room.h / 2 - small(room) - 8);

/** The whole room of a shape with a narrower one, or with an icon; null: the plain ellipse, diamond and rectangle, as before. */
function roomOf(i: Shaped): At | null {
  const more = moreShapeOf(i);
  if (more) return inner(i, more);
  if (i.kind !== "shape" || !i.style.icon) return null;
  const shape = i.style.shape;
  const k = shape === "ellipse" ? Math.SQRT1_2 : shape === "diamond" ? 0.5 : 1;
  return { x: (i.w * (1 - k)) / 2, y: (i.h * (1 - k)) / 2, w: i.w * k, h: i.h * k };
}

/** Where the words go; null: where they always went. */
export function textRoom(i: Shaped): At | null {
  if (isIconItem(i)) return { x: 0, y: i.h - labelRoom(i.h), w: i.w, h: labelRoom(i.h) };
  const room = roomOf(i);
  if (!room || !i.style.icon) return room;
  // below the icon, with the same space left at the bottom as above it: the two stand in the middle together
  const top = above(room) + small(room);
  return { x: room.x, y: room.y + top, w: room.w, h: Math.max(10, room.h - top - above(room)) };
}

/** Where the icon goes (a square), or null. Without words it stands in the middle of its shape. */
export function iconPlace(i: Shaped & Pick<BoardItem, "text">): { x: number; y: number; size: number } | null {
  if (!i.style.icon || i.kind !== "shape") return null;
  if (isIconItem(i)) {
    const room = i.text.trim() ? i.h - labelRoom(i.h) : i.h;
    const size = Math.max(8, Math.min(i.w, room));
    return { x: (i.w - size) / 2, y: (room - size) / 2, size };
  }
  const room = roomOf(i)!;
  const size = small(room);
  return { x: room.x + (room.w - size) / 2, y: room.y + (i.text.trim() ? above(room) : (room.h - size) / 2), size };
}
