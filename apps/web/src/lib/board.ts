/** Whiteboard model and geometry helpers (no React). */

export type ItemKind = "sticky" | "text" | "shape" | "frame" | "connector" | "card" | "drawing" | "image" | "comment" | "table";

export interface BoardItem {
  id: string;
  kind: ItemKind;
  x: number;
  y: number;
  w: number;
  h: number;
  z: number;
  text: string;
  color: string | null;
  style: { shape?: ShapeName; icon?: string; size?: "s" | "m" | "l" | "xl"; end?: "arrow" | "none"; start?: "arrow" | "none"; route?: "straight" | "elbow" | "curved"; line?: "solid" | "dashed"; lineColor?: string; fromAt?: [number, number]; toAt?: [number, number]; vw?: number; vh?: number; stroke?: number; pinned?: boolean; group?: string; align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; font?: string; textSize?: string; textColor?: string; votes?: number; resolved?: boolean; colWidths?: number[]; header?: boolean } & Record<string, unknown>;
  ref_type: "task" | "note" | null;
  ref_id: string | null;
  from_id: string | null;
  to_id: string | null;
  /** The item's revision as the server last reported it (set when loaded or saved; sent back as `base`). */
  updated_at?: string;
}

export interface BoardMeta {
  id: string;
  title: string;
  emoji: string | null;
  viewport: { x?: number; y?: number; zoom?: number };
  version: number;
  created_at: string;
  updated_at: string;
  item_count: number;
  locked?: boolean;
  starred?: boolean;
  /** Offered when a board is started, and not listed with the others. */
  is_template?: boolean;
  /** Just renamed: notes whose link could not follow, and why. */
  links_left?: number;
  links_why?: "" | "locked" | "taken" | "unlinkable";
  /** Just restored, and the note it was drawn in is locked: it was locked too, or could not be. */
  note_locked?: "" | "locked" | "open";
  project_id?: string | null;
  area_id?: string | null;
  /** Just locked: pictures that stay readable, because something unlocked uses them. */
  pictures_open?: number;
}

/** One thing of a board drawn small (the server's `sketch`): where and what colour, never its words. */
export interface SketchItem {
  k: ItemKind | "line";
  x?: number;
  y?: number;
  w?: number;
  h?: number;
  c?: string | null;
  s?: string; // a shape's form
  n?: number; // grey lines for its text
  p?: number[]; // a line: x1, y1, x2, y2
  d?: string; // a drawing's points
  vw?: number;
  vh?: number;
}

/** A board in the trash: it stays until it is deleted for good. */
export interface DeletedBoard extends BoardMeta {
  deleted_at: string;
}

export type CardRef = { title: string; status?: string; kind?: string; excerpt?: string; due_date?: string | null; missing?: boolean };

/** Sticky and shape fills; light colours keep text readable in both themes (as on paper). */
export const PALETTE: Record<string, string> = {
  yellow: "#FDF1A5",
  orange: "#FFDDB8",
  red: "#FFC9C9",
  pink: "#FFD1E3",
  purple: "#E2D4FF",
  blue: "#C6E2FF",
  green: "#C9F2C7",
  gray: "#E6E6EA",
  white: "#FFFFFF",
};
export const fill = (c: string | null, fallback = "yellow") => (c && c.startsWith("#") ? c : PALETTE[c ?? fallback] ?? PALETTE[fallback]!);

export const DEFAULT_SIZE: Record<Exclude<ItemKind, "connector" | "drawing" | "image" | "comment">, [number, number]> = {
  sticky: [180, 140],
  text: [220, 44],
  shape: [180, 110],
  frame: [520, 360],
  card: [240, 92],
  table: [360, 160],
};

let seq = 0;
export const newId = () => `i${Date.now().toString(36)}${(seq++).toString(36)}${Math.random().toString(36).slice(2, 6)}`;

export const center = (i: { x: number; y: number; w: number; h: number }) => ({ x: i.x + i.w / 2, y: i.y + i.h / 2 });

/** Where the line from the box centre towards (tx, ty) leaves the box. */
export function edgePoint(i: { x: number; y: number; w: number; h: number }, tx: number, ty: number) {
  const c = center(i);
  const dx = tx - c.x;
  const dy = ty - c.y;
  if (dx === 0 && dy === 0) return c;
  const sx = dx === 0 ? Infinity : i.w / 2 / Math.abs(dx);
  const sy = dy === 0 ? Infinity : i.h / 2 / Math.abs(dy);
  const s = Math.min(sx, sy);
  return { x: c.x + dx * s, y: c.y + dy * s };
}

/** Items that take up room on the canvas: not arrows, not review comments (pins are overlays). */
export const isBox = (i: BoardItem) => i.kind !== "connector" && i.kind !== "comment";

/** The box around some items. Arrows run between items and add nothing, but a loose end of one does. */
export function bounds(items: BoardItem[]) {
  const loose = items.filter(isLoose).flatMap((c) => [loosePoint(c, "from"), loosePoint(c, "to")].filter((p) => p !== null).map((p) => ({ ...p, w: 0, h: 0 })));
  const boxes = [...items.filter(isBox), ...loose];
  if (!boxes.length) return null;
  const x = Math.min(...boxes.map((i) => i.x));
  const y = Math.min(...boxes.map((i) => i.y));
  const r = Math.max(...boxes.map((i) => i.x + i.w));
  const b = Math.max(...boxes.map((i) => i.y + i.h));
  return { x, y, w: r - x, h: b - y };
}

export const inside = (outer: { x: number; y: number; w: number; h: number }, i: BoardItem) => {
  const c = center(i);
  return c.x >= outer.x && c.x <= outer.x + outer.w && c.y >= outer.y && c.y <= outer.y + outer.h;
};

export const snap = (v: number, on: boolean, step = 10) => (on ? Math.round(v / step) * step : v);

import { arrowLook, arrowHeads, arrowShape, isLoose, loosePoint, LINE_COLORS } from "./boardArrows";
import { iconSvg } from "./boardIcons";
import { strokeSvg } from "./boardInk";
import { iconPlace, isIconItem, moreShapeOf, outlinePaths, type ShapeName, textRoom } from "./boardShapes";
import { markIndent, markRoom, plainWords } from "./boardFormat";
import { COLORS, FONTS } from "./textFormat";
import { bySetOrder, isSkipped } from "./slideOrder";
import { alignNow, boldWeight, EXPORT_FONT, fontOf, inFont, textLook, valignNow, type Fit, LINE_HEIGHT, type RichLine, ellipsize, fitInBox, fitItemText, textDir, textSpec, textWidth, withFont, wrapText } from "./boardText";
export { wrapText, withFont, fontFamily, clearFitCache, subscribeFont, fontEpoch, EXPORT_FONT, alignOf, alignNow, defaultAlign, defaultValign, valignNow, fontOf, sizeOf, textLook, boldWeight, growToFit, fitItemText, fitInBox, LINE_HEIGHT, FIT_MIN, textDir, ellipsize, textSpec } from "./boardText";

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export interface Box {
  x: number;
  y: number;
  w: number;
  h: number;
}
export interface SvgOptions {
  /** Only this part of the board (a frame), edge to edge. */
  box?: Box;
  /** Image file name → data URL, so images are embedded (needed for PNG/PDF). */
  images?: Record<string, string>;
  /** The colour behind it all; white when not given. */
  background?: string;
}

/** A table as a grid of cells with clipped text (header row tinted and bold). */
function tableSvg(i: BoardItem): string {
  const rows = parseTable(i.text);
  const widths = columnFractions(i.style.colWidths, rows[0]!.length);
  const rh = i.h / rows.length;
  const header = i.style.header !== false;
  const id = `clip-${i.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
  const out: string[] = [`<clipPath id="${id}"><rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}"/></clipPath><rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" fill="#ffffff"/>`];
  if (header) out.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${rh}" fill="${fill(i.color, "gray")}"/>`);
  let cy = i.y;
  rows.forEach((row, r) => {
    let cx = i.x;
    row.forEach((cell, c) => {
      const cw = widths[c]! * i.w;
      if (cell) out.push(`<text x="${cx + 6}" y="${cy + rh / 2 + 5}" font-size="13" ${header && r === 0 ? 'font-weight="700" ' : ""}fill="#1d1d22">${esc(cell.slice(0, Math.max(1, Math.floor((cw - 12) / 7))))}</text>`);
      cx += cw;
    });
    cy += rh;
  });
  // grid lines on top
  let gx = i.x;
  for (const f of widths.slice(0, -1)) {
    gx += f * i.w;
    out.push(`<line x1="${gx}" y1="${i.y}" x2="${gx}" y2="${i.y + i.h}" stroke="#c9c9d1"/>`);
  }
  for (let r = 1; r < rows.length; r++) out.push(`<line x1="${i.x}" y1="${i.y + r * rh}" x2="${i.x + i.w}" y2="${i.y + r * rh}" stroke="#c9c9d1"/>`);
  out.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" fill="none" stroke="#55555c"/>`);
  return `<g clip-path="url(#${id})">${out.join("")}</g>`;
}

/** The words of a formatted line: links underlined, what is done struck out. */
const runsSvg = (l: RichLine, bold: boolean) =>
  l.runs.map((t) => {
    const lines = [(t.href || t.underline) && "underline", (l.para.done || t.strike) && "line-through"].filter(Boolean).join(" ");
    const attrs = `${t.bold ? ` font-weight="${boldWeight(bold)}"` : ""}${t.italic ? ' font-style="italic"' : ""}${lines ? ` text-decoration="${lines}"` : ""}`;
    return attrs ? `<tspan${attrs}>${esc(t.text)}</tspan>` : esc(t.text);
  }).join("");
/** The mark before a point: a dot, its number, or a box that is ticked or not. `x` is where it starts (`rtl`: 1 em further). */
function markSvg(l: RichLine, x: number, mid: number, size: number, ink: string): string {
  if (l.para.mark === "bullet") return `<circle cx="${x + size / 2}" cy="${mid}" r="${size * 0.17}" fill="${ink}"/>`;
  if (l.para.mark === "number") return `<text x="${x}" y="${mid + size * 0.35}" font-size="${size}" fill="${ink}">${esc(l.para.label!)}</text>`;
  const line = `fill="none" stroke="${ink}" stroke-width="${size * 0.09}"`;
  return `<rect x="${x + size * 0.08}" y="${mid - size * 0.42}" width="${size * 0.84}" height="${size * 0.84}" rx="${size * 0.15}" ${line}/>${l.para.done ? `<path d="M${x + size * 0.27},${mid} l${size * 0.17},${size * 0.17} l${size * 0.3},${size * -0.34}" ${line}/>` : ""}`;
}

/** A standalone SVG of the board (stickies, shapes, frames, cards, arrows, text). */
export function toSvg(items: BoardItem[], refs: Record<string, CardRef>, title: string, opts: SvgOptions = {}): string {
  return withFont(EXPORT_FONT, () => buildSvg(items, refs, title, opts));
}

function buildSvg(items: BoardItem[], refs: Record<string, CardRef>, title: string, opts: SvgOptions): string {
  const bb = opts.box ?? bounds(items) ?? { x: 0, y: 0, w: 400, h: 300 };
  const pad = opts.box ? 0 : 40;
  const byId = new Map(items.map((i) => [i.id, i]));
  const clips: string[] = [];
  /** Text laid out by `fit` inside `r` (clipped to the item's box): left-aligned from the top, or centred. When it does not
   *  fit even at the smallest size the last visible line ends in "…", as the board shows a "more" sign. */
  const draw = (i: BoardItem, fit: Fit, r: Box, o: { bold?: boolean; align?: "left" | "center" | "right"; valign?: "top" | "middle" | "bottom"; ink?: string }) => {
    const lines = fit.lines.slice(0, fit.shown);
    if (!lines.some(Boolean)) return "";
    const size = fit.size;
    const lh = size * LINE_HEIGHT;
    if (fit.more) lines[lines.length - 1] = ellipsize(lines[lines.length - 1]!, r.w - (fit.rich ? markRoom(fit.rich[lines.length - 1]!.para) * size : 0), (t) => textWidth(t, size, o.bold));
    const id = `tc-${i.id.replace(/[^A-Za-z0-9_-]/g, "")}`;
    clips.push(`<clipPath id="${id}"><rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}"/></clipPath>`);
    const rtl = textDir(i.text) === "rtl";
    const top = r.y + (r.h - lines.length * lh) * (o.valign === "middle" ? 0.5 : o.valign === "bottom" ? 1 : 0);
    const ink = o.ink ?? "#1d1d22";
    const attrs = (align: string) => `${o.bold ? ' font-weight="600"' : ""}${align === "center" ? ' text-anchor="middle"' : (align === "right") !== rtl ? ' text-anchor="end"' : ""}${rtl && align !== "center" ? ' direction="rtl" unicode-bidi="plaintext"' : ""}`;
    const body = lines.map((line, n) => {
      const l = fit.rich?.[n];
      const list = l?.para.mark;
      const align = list || !o.align ? (rtl ? "right" : "left") : o.align; // a list always stands behind its marks
      const room = l ? markRoom(l.para) * size : 0;
      const x = align === "center" ? r.x + r.w / 2 : align === "right" ? r.x + r.w - room : r.x + room;
      const mid = top + n * lh + lh / 2;
      const words = l && !(fit.more && n === lines.length - 1) ? runsSvg(l, !!o.bold) : esc(line);
      return `${l?.first && list ? markSvg(l, rtl ? r.x + r.w - (markIndent(l.para) + 1) * size : r.x + markIndent(l.para) * size, mid, size, ink) : ""}<text x="${x}" y="${mid + size * 0.35}" font-size="${size}" style="white-space:pre"${attrs(align)} fill="${ink}">${words}</text>`;
    }).join("");
    const font = FONTS.find((f) => f.id === fontOf(i));
    return `<g clip-path="url(#${id})"${font ? ` font-family="${esc(font.stack)}"` : ""}>${body}</g>`;
  };
  /** A sticky, shape or text item's words, fitted the way the board draws them. */
  const fitted = (i: BoardItem) => {
    if (!i.text.trim()) return "";
    const sp = textSpec(i);
    const room = textRoom(i) ?? { x: 0, y: 0, w: i.w, h: i.h };
    const r = { x: i.x + room.x + (room.w - sp.w) / 2, y: i.y + room.y + (room.h - sp.h) / 2, w: sp.w, h: sp.h };
    return inFont(i, () => draw(i, fitItemText(i), r, { bold: sp.bold, align: alignNow(i), valign: valignNow(i), ink: COLORS.find((c) => c.id === i.style.textColor)?.light }));
  };
  const cardTitle = (i: BoardItem, title: string) => {
    const box = { x: i.x + 12, y: i.y + 26, w: Math.max(10, i.w - 24), h: Math.max(10, i.h - 36) };
    return title.trim() ? draw({ ...i, text: title, style: {} }, fitInBox(title, box.w, box.h, 14, true), box, { bold: true }) : "";
  };
  const parts: string[] = [];
  for (const i of [...items].sort((a, b) => (a.kind === "frame" ? -1 : 0) - (b.kind === "frame" ? -1 : 0) || a.z - b.z)) {
    if (i.kind === "frame") parts.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" rx="10" fill="#fafafa" stroke="#c9c9d1"/><text x="${i.x + 10}" y="${i.y - 8}" font-size="14" font-weight="600" fill="#55555c">${esc(wrapText(i.text, Math.max(40, i.w - 20), 14, 1, (t) => textWidth(t, 14, true))[0] ?? "")}</text>`);
    else if (i.kind === "table") parts.push(tableSvg(i));
    else if (i.kind === "sticky") parts.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" rx="4" fill="${fill(i.color)}"/>${fitted(i)}`);
    else if (i.kind === "shape") {
      const f = fill(i.color, "white");
      const shape = i.style.shape ?? "rect";
      const more = moreShapeOf(i);
      if (more) {
        const p = outlinePaths(more, i.w, i.h, i.x, i.y);
        parts.push(`<path d="${p.d}" fill="${f}" stroke="#55555c"/>${p.over ? `<path d="${p.over}" fill="none" stroke="#55555c"/>` : ""}`);
      } else if (isIconItem(i)) {
        /* an icon stands on the board without a box */
      } else if (shape === "ellipse") parts.push(`<ellipse cx="${i.x + i.w / 2}" cy="${i.y + i.h / 2}" rx="${i.w / 2}" ry="${i.h / 2}" fill="${f}" stroke="#55555c"/>`);
      else if (shape === "diamond") parts.push(`<polygon points="${i.x + i.w / 2},${i.y} ${i.x + i.w},${i.y + i.h / 2} ${i.x + i.w / 2},${i.y + i.h} ${i.x},${i.y + i.h / 2}" fill="${f}" stroke="#55555c"/>`);
      else parts.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" rx="8" fill="${f}" stroke="#55555c"/>`);
      const at = iconPlace(i);
      if (at && typeof i.style.icon === "string") parts.push(iconSvg(i.style.icon, i.x + at.x, i.y + at.y, at.size, LINE_COLORS[i.style.lineColor ?? ""] ?? "#1d1d22"));
      parts.push(fitted(i));
    } else if (i.kind === "text") parts.push(fitted(i));
    else if (i.kind === "card") {
      const r = refs[`${i.ref_type}:${i.ref_id}`];
      parts.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" rx="8" fill="#ffffff" stroke="#c9c9d1"/><text x="${i.x + 12}" y="${i.y + 20}" font-size="11" fill="#8b8b93">${i.ref_type === "task" ? `Task · ${esc(r?.status ?? "")}` : "Note"}</text>${cardTitle(i, r?.title ?? "")}`);
    } else if (i.kind === "drawing" && strokeSvg(i) !== null) {
      parts.push(strokeSvg(i)!);
    } else if (i.kind === "drawing") {
      const sx = i.w / (i.style.vw || i.w || 1);
      const sy = i.h / (i.style.vh || i.h || 1);
      const pts = i.text.split(" ").map((p) => p.split(",").map(Number)).map(([x, y]) => `${i.x + x! * sx},${i.y + y! * sy}`).join(" ");
      parts.push(`<polyline points="${pts}" fill="none" stroke="${i.color ?? "#55555c"}" stroke-width="${i.style.stroke ?? 3}" stroke-linecap="round" stroke-linejoin="round"/>`);
    } else if (i.kind === "image" && opts.images?.[i.text]) {
      parts.push(`<image href="${opts.images[i.text]}" x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" preserveAspectRatio="xMidYMid meet"/>`);
    } else if (i.kind === "image") {
      parts.push(`<rect x="${i.x}" y="${i.y}" width="${i.w}" height="${i.h}" fill="#f1f1f4" stroke="#c9c9d1"/><text x="${i.x + i.w / 2}" y="${i.y + i.h / 2}" font-size="12" text-anchor="middle" fill="#8b8b93">image</text>`);
    } else if (i.kind === "connector") {
      const s = arrowShape(i, byId);
      if (!s) continue;
      const look = arrowLook(i);
      const head = `url(#arrow${look.key && `-${look.key}`})`;
      const line = s.straight ? `<line x1="${s.from.x}" y1="${s.from.y}" x2="${s.to.x}" y2="${s.to.y}"` : `<path d="${s.d}" fill="none"`;
      parts.push(`${line} stroke="${look.color ?? "#55555c"}" stroke-width="${look.width}" ${look.dash ? `stroke-dasharray="${look.dash}" ` : ""}${look.start ? `marker-start="${head}"${look.end ? " " : ""}` : ""}${look.end ? `marker-end="${head}"` : ""}/>`);
      if (i.text) parts.push(`<text x="${s.mid.x}" y="${s.mid.y - 6}"${s.straight ? "" : ' stroke="#ffffff" stroke-width="4" paint-order="stroke"'} font-size="12" text-anchor="middle" fill="#55555c">${esc(i.text)}</text>`);
    }
  }
  const top = opts.box ? 0 : 20;
  const heads = arrowHeads(items.filter((i) => i.kind === "connector")).map(({ key, color, scale }) => `<marker id="arrow-${key}" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="${8 * scale}" markerHeight="${8 * scale}" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="${color ?? "#55555c"}"/></marker>`).join("");
  const vb = `${bb.x - pad} ${bb.y - pad - top} ${bb.w + pad * 2} ${bb.h + pad * 2 + top}`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${vb}" width="${bb.w + pad * 2}" height="${bb.h + pad * 2 + top}" font-family="${esc(EXPORT_FONT)}"><title>${esc(title)}</title><defs>${clips.join("")}<marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="8" markerHeight="8" orient="auto-start-reverse"><path d="M0,0 L10,5 L0,10 z" fill="#55555c"/></marker>${heads}</defs><rect x="${bb.x - pad}" y="${bb.y - pad - top}" width="100%" height="100%" fill="${opts.background ?? "#ffffff"}"/>${parts.join("")}</svg>`;
}

/** Points of a pen stroke (world coordinates) → a drawing item's box and compact path. */
export function strokeToItem(points: { x: number; y: number }[]) {
  const xs = points.map((p) => p.x);
  const ys = points.map((p) => p.y);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  const w = Math.max(1, Math.max(...xs) - x);
  const h = Math.max(1, Math.max(...ys) - y);
  const r = (v: number) => Math.round(v * 10) / 10;
  return { x, y, w, h, text: points.map((p) => `${r(p.x - x)},${r(p.y - y)}`).join(" ") };
}

/** The server accepts at most this much text per item. */
export const MAX_TEXT = 10_000;
/** Pen strokes are thinned to about this many points, so a long drawing always fits in MAX_TEXT. */
export const MAX_STROKE_POINTS = 400;

/** Ramer–Douglas–Peucker: drop points that lie within `tol` of the line through their neighbours. */
export function simplifyPoints<P extends { x: number; y: number }>(points: P[], tol: number): P[] {
  if (points.length <= 2) return points;
  const keep = new Uint8Array(points.length);
  keep[0] = keep[points.length - 1] = 1;
  const stack: [number, number][] = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop()!;
    const pa = points[a]!;
    const pb = points[b]!;
    const dx = pb.x - pa.x;
    const dy = pb.y - pa.y;
    const len = Math.hypot(dx, dy);
    let far = -1;
    let max = tol;
    for (let i = a + 1; i < b; i++) {
      const p = points[i]!;
      const d = len === 0 ? Math.hypot(p.x - pa.x, p.y - pa.y) : Math.abs(dy * p.x - dx * p.y + pb.x * pa.y - pb.y * pa.x) / len;
      if (d > max) {
        max = d;
        far = i;
      }
    }
    if (far >= 0) {
      keep[far] = 1;
      stack.push([a, far], [far, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

/** A pen stroke that is light enough to save: simplified, and never more than `max` points
 *  (the tolerance grows until it fits; a last resort samples evenly). */
export function simplifyStroke<P extends { x: number; y: number }>(points: P[], max = MAX_STROKE_POINTS, tol = 0.8): P[] {
  let out = simplifyPoints(points, tol);
  for (let t = tol * 2; out.length > max && t < 200; t *= 2) out = simplifyPoints(points, t);
  if (out.length > max) {
    const step = (out.length - 1) / (max - 1);
    out = Array.from({ length: max }, (_, i) => out[Math.round(i * step)]!);
  }
  return out;
}

/** The server refuses coordinates and a saved view beyond this (packages/ppos/domain/boards.py MAX_COORD). */
export const MAX_COORD = 1_000_000;
const lim = (v: number) => (Number.isFinite(v) ? Math.max(-MAX_COORD, Math.min(MAX_COORD, v)) : 0);

/** The view kept where the server will take it: the middle of the screen stays within the board's limits, and so does the saved offset. */
export function clampView(v: { x: number; y: number; zoom: number }, w: number, h: number): { x: number; y: number; zoom: number } {
  const zoom = Number.isFinite(v.zoom) && v.zoom > 0 ? Math.max(0.05, Math.min(4, v.zoom)) : 1;
  const cx = lim((w / 2 - (Number.isFinite(v.x) ? v.x : 0)) / zoom);
  const cy = lim((h / 2 - (Number.isFinite(v.y) ? v.y : 0)) / zoom);
  const x = lim(w / 2 - cx * zoom);
  const y = lim(h / 2 - cy * zoom);
  return x === v.x && y === v.y && zoom === v.zoom ? v : { x, y, zoom };
}

/** An item kept inside the board's limits (same object when it already is). */
export function clampPlace(item: BoardItem): BoardItem {
  const x = lim(item.x);
  const y = lim(item.y);
  const w = Math.max(0, lim(item.w));
  const h = Math.max(0, lim(item.h));
  const z = lim(item.z);
  return x === item.x && y === item.y && w === item.w && h === item.h && z === item.z ? item : { ...item, x, y, w, h, z };
}

/** The server's reason for refusing an item, in words for people. */
export function refusedWhy(reason: string): string {
  if (/out of range/.test(reason)) return "It was too far from the rest of the board. It has been moved back onto the board and saved again.";
  if (/too long/.test(reason)) return "Its text is longer than a board item can hold. Shorten it or split it across two items.";
  return reason;
}

/** An item that the server will accept: over-long text is cut (a table cell by cell) and a drawing is thinned.
 *  Returns the same object when nothing needs to change; `cut` says whether something was lost. */
export function clampItem(item: BoardItem): { item: BoardItem; cut: boolean } {
  if (item.text.length <= MAX_TEXT) return { item, cut: false };
  if (item.kind === "drawing") {
    const pts = item.text.split(" ").map((p) => {
      const [x, y] = p.split(",").map(Number);
      return { x: x ?? 0, y: y ?? 0 };
    });
    return { item: { ...item, text: simplifyStroke(pts).map((p) => `${p.x},${p.y}`).join(" ") }, cut: true };
  }
  if (item.kind === "table") {
    const rows = parseTable(item.text);
    const per = Math.max(1, Math.floor(MAX_TEXT / (rows.length * rows[0]!.length)) - 1);
    return { item: { ...item, text: formatTable(rows.map((r) => r.map((c) => c.slice(0, per)))) }, cut: true };
  }
  return { item: { ...item, text: item.text.slice(0, MAX_TEXT) }, cut: true };
}

// ---- layout: align, distribute, tidy (B-044); pinned items never move (B-048)

export type AlignEdge = "left" | "hcenter" | "right" | "top" | "vcenter" | "bottom";
export type Pos = { id: string; x: number; y: number; w?: number };

export const isPinned = (i: BoardItem) => i.style?.pinned === true;
const movable = (items: BoardItem[]) => items.filter((i) => isBox(i) && !isPinned(i));

/** New positions that line the items up on one edge or centre line of their bounding box. */
export function align(items: BoardItem[], edge: AlignEdge): Pos[] {
  const bb = bounds(items.filter(isBox));
  if (!bb) return [];
  return movable(items).map((i) => {
    switch (edge) {
      case "left":
        return { id: i.id, x: bb.x, y: i.y };
      case "hcenter":
        return { id: i.id, x: bb.x + (bb.w - i.w) / 2, y: i.y };
      case "right":
        return { id: i.id, x: bb.x + bb.w - i.w, y: i.y };
      case "top":
        return { id: i.id, x: i.x, y: bb.y };
      case "vcenter":
        return { id: i.id, x: i.x, y: bb.y + (bb.h - i.h) / 2 };
      case "bottom":
        return { id: i.id, x: i.x, y: bb.y + bb.h - i.h };
    }
  });
}

/** Equal gaps between items along one axis; the first and last stay where they are. */
export function distribute(items: BoardItem[], axis: "x" | "y"): Pos[] {
  const boxes = items.filter(isBox);
  if (boxes.length < 3) return [];
  const size = axis === "x" ? "w" : "h";
  const sorted = [...boxes].sort((a, b) => a[axis] - b[axis]);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const span = last[axis] + last[size] - first[axis];
  const total = sorted.reduce((s, i) => s + i[size], 0);
  const gap = (span - total) / (sorted.length - 1);
  let at = first[axis];
  const out: Pos[] = [];
  for (const i of sorted) {
    if (!isPinned(i)) out.push({ id: i.id, x: axis === "x" ? at : i.x, y: axis === "y" ? at : i.y });
    at += i[size] + gap;
  }
  return out;
}

/** Arrange items in a tidy grid (reading order kept), starting at their top-left corner. */
export function tidy(items: BoardItem[], gap = 20): Pos[] {
  const boxes = movable(items);
  if (!boxes.length) return [];
  const bb = bounds(boxes)!;
  const cols = Math.max(1, Math.ceil(Math.sqrt(boxes.length)));
  const cellW = Math.max(...boxes.map((i) => i.w));
  // reading order: rows of roughly the same height, then left to right
  const rowH = Math.max(1, Math.min(...boxes.map((i) => i.h)) / 2);
  const ordered = [...boxes].sort((a, b) => Math.round(a.y / rowH) - Math.round(b.y / rowH) || a.x - b.x);
  const out: Pos[] = [];
  let y = bb.y;
  for (let r = 0; r * cols < ordered.length; r++) {
    const row = ordered.slice(r * cols, r * cols + cols);
    row.forEach((i, c) => out.push({ id: i.id, x: bb.x + c * (cellW + gap), y }));
    y += Math.max(...row.map((i) => i.h)) + gap;
  }
  return out;
}

/** Apply positions (and widths, when given) to a list of items (unchanged ones keep their identity). */
export function place(items: BoardItem[], pos: Pos[]): BoardItem[] {
  const m = new Map(pos.map((p) => [p.id, p]));
  return items.map((i) => {
    const p = m.get(i.id);
    if (!p) return i;
    const x = Math.round(p.x);
    const y = Math.round(p.y);
    const w = p.w === undefined ? i.w : Math.round(p.w);
    return x !== i.x || y !== i.y || w !== i.w ? { ...i, x, y, w } : i;
  });
}

// ---------------------------------------------------------------- mind map and kanban (B-049)

export interface MindOpts {
  hGap?: number;
  vGap?: number;
}

/** The box an arrow starts from (the "parent" of the box it points to), if both ends are boxes. */
const parentArrow = (items: BoardItem[], id: string) => {
  const boxes = new Set(items.filter(isBox).map((i) => i.id));
  return items.find((c) => c.kind === "connector" && c.to_id === id && !!c.from_id && c.from_id !== id && boxes.has(c.from_id));
};

/** The top of the tree an item hangs from: walk arrows backwards (first parent found; cycles stop the walk). */
export function mindRoot(items: BoardItem[], id: string): string {
  const seen = new Set<string>();
  let cur = id;
  for (;;) {
    seen.add(cur);
    const a = parentArrow(items, cur);
    if (!a || seen.has(a.from_id!)) return cur;
    cur = a.from_id!;
  }
}

/** Positions for the tree below `rootId` (arrows from → to). Children sit in a column to the right of their parent,
 *  stacked in their current top-to-bottom order and centred on it; a root with 4+ children grows to both sides.
 *  The root and pinned items stay put (a pinned item's own children still follow it). */
export function mindMapLayout(items: BoardItem[], rootId: string, opts: MindOpts = {}): Pos[] {
  const hGap = opts.hGap ?? 80;
  const vGap = opts.vGap ?? 24;
  const boxes = new Map(items.filter(isBox).map((i) => [i.id, i]));
  const root = boxes.get(rootId);
  if (!root) return [];
  const arrows = new Map<string, string[]>();
  for (const c of items) if (c.kind === "connector" && c.from_id && c.to_id && boxes.has(c.from_id) && boxes.has(c.to_id)) arrows.set(c.from_id, [...(arrows.get(c.from_id) ?? []), c.to_id]);
  const kids = new Map<string, BoardItem[]>();
  const seen = new Set([rootId]);
  const queue = [rootId];
  while (queue.length) {
    const id = queue.shift()!;
    const list: BoardItem[] = [];
    for (const to of arrows.get(id) ?? []) {
      if (seen.has(to)) continue;
      seen.add(to);
      list.push(boxes.get(to)!);
    }
    list.sort((a, b) => a.y - b.y || a.x - b.x);
    kids.set(id, list);
    queue.push(...list.map((i) => i.id));
  }
  const H = new Map<string, number>();
  const height = (n: BoardItem): number => {
    const ks = kids.get(n.id) ?? [];
    const h = Math.max(n.h, ks.reduce((t, k) => t + height(k), 0) + vGap * Math.max(0, ks.length - 1));
    H.set(n.id, h);
    return h;
  };
  height(root);
  const pos = new Map<string, Pos>();
  const stack = (parent: Box, list: BoardItem[], dir: 1 | -1) => {
    if (!list.length) return;
    let top = parent.y + parent.h / 2 - (list.reduce((t, k) => t + H.get(k.id)!, 0) + vGap * (list.length - 1)) / 2;
    for (const k of list) {
      const cy = top + H.get(k.id)! / 2;
      top += H.get(k.id)! + vGap;
      const p = isPinned(k) ? { x: k.x, y: k.y } : { x: dir > 0 ? parent.x + parent.w + hGap : parent.x - hGap - k.w, y: cy - k.h / 2 };
      if (!isPinned(k)) pos.set(k.id, { id: k.id, ...p });
      stack({ ...p, w: k.w, h: k.h }, kids.get(k.id) ?? [], dir);
    }
  };
  const top = kids.get(rootId) ?? [];
  if (top.length >= 4) {
    const right: BoardItem[] = [];
    const left: BoardItem[] = [];
    let hr = 0;
    let hl = 0;
    for (const k of top) {
      if (hr <= hl) (right.push(k), (hr += H.get(k.id)! + vGap));
      else (left.push(k), (hl += H.get(k.id)! + vGap));
    }
    stack(root, right, 1);
    stack(root, left, -1);
  } else stack(root, top, 1);
  return [...pos.values()];
}

/** A new child (or sibling) of a sticky or shape in a mind map, joined by an arrow, with the whole tree laid out again.
 *  Null when the item can't have one (a sibling needs a parent). */
export function addMindNode(items: BoardItem[], id: string, mode: "child" | "sibling"): { items: BoardItem[]; id: string } | null {
  const node = items.find((i) => i.id === id);
  if (!node || (node.kind !== "sticky" && node.kind !== "shape")) return null;
  const parentId = mode === "child" ? id : parentArrow(items, id)?.from_id;
  const parent = items.find((i) => i.id === parentId);
  if (!parent) return null;
  const z = Math.max(0, ...items.map((i) => i.z)) + 1;
  const sibs = items.filter((c) => c.kind === "connector" && c.from_id === parent.id).map((c) => items.find((i) => i.id === c.to_id)).filter((i): i is BoardItem => !!i && isBox(i));
  // the layout keeps the current top-to-bottom order: a child goes last, a sibling right after the item
  const y = mode === "sibling" ? node.y + 0.5 : sibs.length ? Math.max(...sibs.map((s) => s.y)) + 1 : parent.y;
  const style: BoardItem["style"] = {};
  if (node.style.shape) style.shape = node.style.shape;
  Object.assign(style, textLook(node));
  const child: BoardItem = { id: newId(), kind: node.kind, x: parent.x + parent.w + 80, y, w: node.w, h: node.h, z, text: "", color: node.color, style, ref_type: null, ref_id: null, from_id: null, to_id: null };
  const arrow: BoardItem = { id: newId(), kind: "connector", x: 0, y: 0, w: 0, h: 0, z: z + 1, text: "", color: null, style: { end: "arrow" }, ref_type: null, ref_id: null, from_id: parent.id, to_id: child.id };
  const next = [...items, child, arrow];
  return { items: place(next, mindMapLayout(next, mindRoot(next, parent.id))), id: child.id };
}

/** Kanban: frames marked style.kanban = group id, style.col = position. Cards are stickies, cards and shapes. */
export const isKanbanColumn = (i: BoardItem) => i.kind === "frame" && typeof i.style.kanban === "string";
export const isKanbanCard = (i: BoardItem) => i.kind === "sticky" || i.kind === "card" || i.kind === "shape";
export const KANBAN_PAD = 20;
export const KANBAN_TOP = 48;

/** The cards in a column (centre inside it), top to bottom. */
export const cardsIn = (column: BoardItem, items: BoardItem[]) => items.filter((i) => isKanbanCard(i) && inside(column, i)).sort((a, b) => a.y - b.y || a.x - b.x);

/** A column's cards stacked top to bottom below its title, as wide as the column allows (pinned cards stay put). */
export function stackColumn(column: BoardItem, items: BoardItem[], gap = 12): Pos[] {
  const out: Pos[] = [];
  let y = column.y + KANBAN_TOP;
  for (const i of cardsIn(column, items)) {
    if (isPinned(i)) continue;
    out.push({ id: i.id, x: column.x + KANBAN_PAD, y, w: column.w - KANBAN_PAD * 2 });
    y += i.h + gap;
  }
  return out;
}

/** After cards were dropped: re-stack every column a moved card now sits in or has left. `origin` holds where they started.
 *  A column that was itself moved keeps what it carried. */
export function kanbanDrop(items: BoardItem[], origin: Map<string, { x: number; y: number }>): Pos[] {
  const cols = items.filter(isKanbanColumn);
  if (!cols.length) return [];
  const touched = new Set<string>();
  for (const [id, o] of origin) {
    const i = items.find((x) => x.id === id);
    if (!i || !isKanbanCard(i)) continue;
    for (const probe of [i, { ...i, x: o.x, y: o.y }]) {
      const c = cols.find((col) => inside(col, probe));
      if (c) touched.add(c.id);
    }
  }
  return cols.filter((c) => touched.has(c.id) && !origin.has(c.id)).flatMap((c) => stackColumn(c, items));
}

/** Three empty columns, side by side, centred on a point. */
export function newKanban(at: { x: number; y: number }, items: BoardItem[]): BoardItem[] {
  const group = newId();
  const [w, h] = [260, 520];
  let x0 = Math.round((at.x - (3 * w + 2 * KANBAN_PAD) / 2) / 10) * 10;
  let y0 = Math.round((at.y - h / 2) / 10) * 10;
  // never on top of existing things (they would count as cards): go right of the content instead
  const area = { x: x0, y: y0, w: 3 * w + 2 * KANBAN_PAD, h };
  const boxes = items.filter(isBox);
  if (boxes.some((i) => i.x < area.x + area.w && i.x + i.w > area.x && i.y < area.y + area.h && i.y + i.h > area.y)) {
    const bb = bounds(boxes)!;
    x0 = Math.round((bb.x + bb.w + 120) / 10) * 10;
    y0 = Math.round(bb.y / 10) * 10;
  }
  const z = Math.min(0, ...items.map((i) => i.z)) - 1;
  return ["To do", "Doing", "Done"].map((text, n) => ({ id: newId(), kind: "frame", x: x0 + n * (w + KANBAN_PAD), y: y0, w, h, z, text, color: "gray", style: { kanban: group, col: n }, ref_type: null, ref_id: null, from_id: null, to_id: null }));
}

/** A new column to the right of the group's last one. */
export function addKanbanColumn(items: BoardItem[], column: BoardItem): BoardItem | null {
  const group = column.style.kanban;
  if (typeof group !== "string") return null;
  const cols = items.filter((i) => i.kind === "frame" && i.style.kanban === group);
  const last = cols.reduce((a, b) => (Number(b.style.col ?? 0) >= Number(a.style.col ?? 0) ? b : a));
  return { ...last, id: newId(), x: last.x + last.w + KANBAN_PAD, text: "New column", style: { kanban: group, col: Number(last.style.col ?? 0) + 1 }, z: Math.min(0, ...items.map((i) => i.z)) - 1 };
}

// ---------------------------------------------------------------- find, slides, minimap (B-046, B-047)

/** The text a person sees on an item (cards show their live title). */
export function itemText(i: BoardItem, refs: Record<string, CardRef>): string {
  if (i.kind === "card") return refs[`${i.ref_type}:${i.ref_id}`]?.title ?? "";
  if (i.kind === "drawing" || i.kind === "image") return "";
  if (i.kind === "table") return parseTable(i.text).flat().filter(Boolean).join(" ");
  return i.text;
}

/** Kinds whose text is shown formatted. */
export const hasFormat = (i: Pick<BoardItem, "kind">) => i.kind === "sticky" || i.kind === "text" || i.kind === "shape";
const words = new WeakMap<BoardItem, string>(); // read for every item each time the board is drawn; forgotten with the item
/** `itemText` without the marks of the format. */
export function itemWords(i: BoardItem, refs: Record<string, CardRef>): string {
  if (!hasFormat(i)) return itemText(i, refs);
  let w = words.get(i);
  if (w === undefined) words.set(i, (w = plainWords(i.text)));
  return w;
}

/** Items whose text contains the query (case-insensitive), in reading order. */
export function findItems(items: BoardItem[], refs: Record<string, CardRef>, query: string): BoardItem[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  return items.filter((i) => i.kind !== "comment" && (itemText(i, refs).toLowerCase().includes(q) || (hasFormat(i) && plainWords(i.text).toLowerCase().includes(q)))).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** The frames as slides: in the order set by hand (lib/slideOrder), else in reading order (rows top to bottom, then left to
 *  right). A board without frames is one slide. */
export function slides(items: BoardItem[]): (Box & { title: string; id: string | null; skip: boolean })[] {
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.y - b.y || a.x - b.x);
  if (!frames.length) {
    const bb = bounds(items);
    return bb ? [{ ...bb, title: "", id: null, skip: false }] : [];
  }
  const rows: BoardItem[][] = [];
  for (const f of frames) {
    const row = rows[rows.length - 1];
    // same row while it starts above the middle of the row's first frame
    if (row && f.y < row[0]!.y + row[0]!.h / 2) row.push(f);
    else rows.push([f]);
  }
  return bySetOrder(rows.flatMap((r) => r.sort((a, b) => a.x - b.x))).map((f) => ({ x: f.x, y: f.y, w: f.w, h: f.h, title: f.text, id: f.id, skip: isSkipped(f) }));
}

/** What a slide shows: the frame plus its title above it (a frameless board has no title strip). */
export const slideArea = (s: Box & { id: string | null }): Box => (s.id ? { x: s.x, y: s.y - 30, w: s.w, h: s.h + 30 } : s);

/** The viewport that shows a box centred in a w×h screen with a margin. */
export function fitBox(box: Box, w: number, h: number, margin = 40, maxZoom = 4) {
  const zoom = Math.max(0.05, Math.min(maxZoom, (w - margin * 2) / box.w, (h - margin * 2) / box.h));
  return { zoom, x: w / 2 - (box.x + box.w / 2) * zoom, y: h / 2 - (box.y + box.h / 2) * zoom };
}

/** The part of the board the screen shows (world coordinates). */
export const visibleBox = (vp: { x: number; y: number; zoom: number }, w: number, h: number): Box => ({ x: -vp.x / vp.zoom, y: -vp.y / vp.zoom, w: w / vp.zoom, h: h / vp.zoom });

/** Smallest box holding both. */
export function union(a: Box, b: Box): Box {
  const x = Math.min(a.x, b.x);
  const y = Math.min(a.y, b.y);
  return { x, y, w: Math.max(a.x + a.w, b.x + b.w) - x, h: Math.max(a.y + a.h, b.y + b.h) - y };
}

// ---------------------------------------------------------------- comments and dot-voting (B-045)

/** Pin size of a review comment (world units). */
export const PIN = 24;

export const isComment = (i: BoardItem) => i.kind === "comment";
export const isResolved = (i: BoardItem) => i.style?.resolved === true;
export const commentsOf = (items: BoardItem[]) => items.filter(isComment);
export const openComments = (items: BoardItem[]) => commentsOf(items).filter((c) => !isResolved(c));

/** Where a comment pin sits (its top-left corner): at the top-right of the item it is attached to,
 *  shifted left for every earlier comment on the same item; a free comment stays where it was dropped. */
export function commentAnchor(c: BoardItem, items: BoardItem[]): { x: number; y: number } {
  const target = c.to_id ? items.find((i) => i.id === c.to_id && i.kind !== "comment") : undefined;
  if (!target) return { x: c.x, y: c.y };
  const n = items.filter((i) => i.kind === "comment" && i.to_id === c.to_id && (i.z < c.z || (i.z === c.z && items.indexOf(i) < items.indexOf(c)))).length;
  return { x: target.x + target.w - PIN / 2 - n * (PIN + 4), y: target.y - PIN / 2 };
}

/** Items that can be voted on (dot-voting): words, shapes and pictures, not frames, arrows or pins. */
export const isVotable = (i: BoardItem) => ["sticky", "card", "shape", "text", "image", "table"].includes(i.kind);
export const votesOf = (i: BoardItem) => (typeof i.style?.votes === "number" && i.style.votes > 0 ? Math.floor(i.style.votes) : 0);
export const totalVotes = (items: BoardItem[]) => items.reduce((s, i) => s + (isVotable(i) ? votesOf(i) : 0), 0);

/** Items with votes, most votes first (ties in reading order), at most `limit`. */
export function voteResults(items: BoardItem[], refs: Record<string, CardRef>, limit = 10): { item: BoardItem; votes: number; label: string }[] {
  return items
    .filter((i) => isVotable(i) && votesOf(i) > 0)
    .sort((a, b) => votesOf(b) - votesOf(a) || a.y - b.y || a.x - b.x)
    .slice(0, limit)
    .map((item) => ({ item, votes: votesOf(item), label: itemWords(item, refs).trim().split("\n")[0]!.slice(0, 60) || (item.kind === "image" ? "Image" : "(empty)") }));
}

// ---------------------------------------------------------------- tables (B-049)

export const TABLE_MAX_ROWS = 50;
export const TABLE_MAX_COLS = 12;

/** A table's text is TSV: rows split by a newline, cells by a tab. Ragged rows are padded; never empty. */
export function parseTable(text: string): string[][] {
  const rows = text.split("\n").map((r) => r.replace(/\r$/, "").split("\t"));
  const cols = Math.max(1, ...rows.map((r) => r.length));
  return rows.map((r) => Array.from({ length: cols }, (_, c) => r[c] ?? ""));
}

/** Rows → TSV; tabs and line breaks inside a cell become spaces. */
export function formatTable(rows: string[][]): string {
  return rows.map((r) => r.map((c) => c.replace(/[\t\r\n]+/g, " ")).join("\t")).join("\n");
}

/** Delimited text as rows of cells (RFC 4180 style): `"quoted"` fields may hold the delimiter, line breaks and `""` quotes. */
export function parseDelimited(text: string, delim = "\t"): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let atStart = true; // a quote only opens a field at its very start
  const endRow = () => {
    row.push(cell);
    rows.push(row);
    row = [];
    cell = "";
    atStart = true;
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i++;
        } else quoted = false;
      } else cell += ch;
    } else if (ch === '"' && atStart) {
      quoted = true;
      atStart = false;
    } else if (ch === delim) {
      row.push(cell);
      cell = "";
      atStart = true;
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
    } else {
      cell += ch;
      atStart = false;
    }
  }
  if (cell || row.length || !atStart) endRow();
  return rows;
}

/** Light Markdown in a pasted cell (`**bold**`, `_it_`, `` `code` ``) shown as plain words. */
const plainCell = (c: string) => c.trim().replace(/\*\*(.+?)\*\*|__(.+?)__/g, "$1$2").replace(/`([^`]+)`/g, "$1");

/** Pasted text that is a table: TSV from a spreadsheet (Excel and Sheets quote cells that hold line breaks or quotes),
 *  or a Markdown pipe table. Null for anything else. */
export function tableFromPaste(text: string): { rows: string[][]; cutRows: number; cutCols: number } | null {
  const pipe = (l: string) => l.trim().startsWith("|") && l.trim().endsWith("|") && l.trim().length > 2;
  const lines = text.split(/\r?\n/);
  while (lines.length && !lines[lines.length - 1]!.trim()) lines.pop();
  if (lines.length < 1) return null;
  let rows: string[][];
  if (lines.length >= 2 && lines.every(pipe)) {
    const split = (l: string) => l.trim().slice(1, -1).split("|").map(plainCell);
    rows = lines.filter((l) => !/^\s*\|[\s:|-]+\|\s*$/.test(l) || !l.includes("-")).map(split);
  } else if (text.includes("\t")) {
    rows = parseDelimited(text.replace(/(\r?\n)+$/, ""), "\t").map((r) => r.map((c) => c.trim()));
  } else return null;
  const cols = Math.max(...rows.map((r) => r.length));
  if (cols < 2 || !rows.length) return null;
  const cell = (c: string | undefined) => (c ?? "").replace(/\s*\r?\n\s*/g, " "); // a table cell is one line
  return {
    rows: rows.slice(0, TABLE_MAX_ROWS).map((r) => Array.from({ length: Math.min(cols, TABLE_MAX_COLS) }, (_, c) => cell(r[c]))),
    cutRows: Math.max(0, rows.length - TABLE_MAX_ROWS),
    cutCols: Math.max(0, cols - TABLE_MAX_COLS),
  };
}

/** Add (positive) or remove (negative) rows and columns: additions go at the end, removals from `at` (default the end).
 *  Never fewer than 1 row or 1 column, never more than the limits. */
export function resizeTable(rows: string[][], dRows: number, dCols: number, at: { r?: number; c?: number } = {}): string[][] {
  let out = rows.map((r) => [...r]);
  const cols = () => out[0]!.length;
  for (let n = 0; n < dRows && out.length < TABLE_MAX_ROWS; n++) out.push(Array(cols()).fill(""));
  for (let n = 0; n > dRows && out.length > 1; n--) out.splice(Math.min(at.r ?? out.length - 1, out.length - 1), 1);
  for (let n = 0; n < dCols && cols() < TABLE_MAX_COLS; n++) out = out.map((r) => [...r, ""]);
  for (let n = 0; n > dCols && cols() > 1; n--) {
    const c = Math.min(at.c ?? cols() - 1, cols() - 1);
    out = out.map((r) => r.filter((_, k) => k !== c));
  }
  return out;
}

/** Relative column widths as fractions that add up to 1 (equal when missing or unusable). */
export function columnFractions(widths: unknown, cols: number): number[] {
  const w = Array.isArray(widths) && widths.length === cols && widths.every((x) => typeof x === "number" && x > 0) ? (widths as number[]) : Array(cols).fill(1);
  const sum = w.reduce((a, b) => a + b, 0);
  return w.map((x) => x / sum);
}

/** A table item after adding or removing rows/columns: the text, the column widths and the box follow
 *  (a new row or column is as big as the average one; removing one gives its space back). */
export function resizedTable(item: BoardItem, dRows: number, dCols: number, at: { r?: number; c?: number } = {}): BoardItem {
  const rows = parseTable(item.text);
  const next = resizeTable(rows, dRows, dCols, at);
  const nr = next.length;
  const nc = next[0]!.length;
  const h = Math.max(30, Math.round((item.h / rows.length) * nr));
  let style = item.style;
  let w = item.w;
  if (nc !== rows[0]!.length) {
    const fr = columnFractions(item.style.colWidths, rows[0]!.length);
    const colW = fr.map((f) => f * item.w);
    const avg = item.w / rows[0]!.length;
    let ws = colW;
    if (nc > rows[0]!.length) ws = [...colW, ...Array(nc - colW.length).fill(avg)];
    else {
      ws = [...colW];
      for (let n = rows[0]!.length; n > nc; n--) ws.splice(Math.min(at.c ?? ws.length - 1, ws.length - 1), 1);
    }
    w = Math.max(40, Math.round(ws.reduce((a, b) => a + b, 0)));
    style = { ...style, colWidths: ws.map((x) => Math.round(x)) };
  }
  return { ...item, text: formatTable(next), h, w, style };
}
