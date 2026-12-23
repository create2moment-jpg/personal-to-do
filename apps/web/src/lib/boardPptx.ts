/** What a PowerPoint export holds: the board's own geometry written as shapes, lines, tables and pictures (no React).
 *  The server (infrastructure/pptx_export.py) turns this into the file. */
import { type Box, type BoardItem, type CardRef, bounds, columnFractions, fill, parseTable, slides } from "./board";
import { arrowLook, arrowShape, LINE_COLORS, type Point } from "./boardArrows";
import { iconSvg } from "./boardIcons";
import { isMarker } from "./boardInk";
import { iconPlace, isIconItem, type MoreShape, moreShapeOf, textRoom } from "./boardShapes";
import { parseFormat, type Para } from "./boardFormat";
import { alignNow, EXPORT_FONT, fitInBox, fitItemText, fontOf, inFont, textDir, textSpec, textWidth, valignNow, withFont } from "./boardText";
import { COLORS } from "./textFormat";

const INK = "#1d1d22";
const EDGE = "#55555c";
const SOFT = "#c9c9d1";

export interface Words {
  paras: { runs: { t: string; b?: boolean; i?: boolean; u?: boolean; s?: boolean; href?: string }[]; mark?: "bullet" | "number" | "check"; label?: string; indent?: number; done?: boolean }[];
  size: number;
  bold?: boolean;
  color?: string;
  align?: "left" | "center" | "right";
  valign?: "top" | "middle" | "bottom";
  font?: string;
  inset?: number;
  rtl?: boolean;
}
export type Element =
  | ({ type: "shape"; id?: string; geom: "rect" | "round" | "ellipse" | "diamond" | "none" | Exclude<MoreShape, "person">; fill?: string; line?: string; line_width?: number; radius?: number; text?: Words; /** Written after the arrows, to lie on top of them. */ label?: true } & Box)
  | { type: "line"; points: [number, number][]; arrow?: boolean; color: string; width: number; dash?: boolean; start_arrow?: boolean; end_arrow?: boolean; from?: string; to?: string; opacity?: number }
  | ({ type: "table"; rows: string[][]; widths: number[]; header: boolean; header_fill: string } & Box)
  | ({ type: "picture"; name: string; /** An icon, still as SVG: the export makes a PNG of it. */ svg?: string; data?: string } & Box);
export interface DeckSlide {
  title: string;
  notes?: string;
  box: Box;
  items: Element[];
}
export interface Deck {
  title: string;
  slides: DeckSlide[];
}

const plain = (text: string): Words["paras"] => text.split("\n").map((t) => ({ runs: [{ t }] }));
const rich = (paras: Para[]): Words["paras"] =>
  paras.map((p) => ({
    runs: p.runs.map((r) => ({ t: r.text, ...(r.bold && { b: true }), ...(r.italic && { i: true }), ...(r.underline && { u: true }), ...(r.strike && { s: true }), ...(r.href && { href: r.href }) })),
    ...(p.mark && { mark: p.mark, indent: p.indent, ...(p.label && { label: p.label }), ...(p.done && { done: true }) }),
  }));

/** A sticky's, shape's or text item's words, at the size the board shows them. */
function words(i: BoardItem): Words | undefined {
  if (!i.text.trim()) return undefined;
  const sp = textSpec(i);
  const fit = inFont(i, () => fitItemText(i));
  const paras = parseFormat(i.text);
  return {
    paras: paras ? rich(paras) : plain(i.text),
    size: fit.size,
    bold: sp.bold,
    color: COLORS.find((c) => c.id === i.style.textColor)?.light ?? INK,
    align: alignNow(i),
    valign: valignNow(i),
    font: fontOf(i) ?? "sans",
    inset: Math.max(0, Math.min(sp.inset, i.w / 8, i.h / 8)),
    ...(textDir(i.text) === "rtl" && { rtl: true }),
  };
}

/** The points of an arrow's path: corners as they are (a rounded one by its corner point), curves in small steps. */
export function pathPoints(d: string): Point[] {
  const out: Point[] = [];
  const add = (p: Point) => {
    const last = out[out.length - 1];
    if (!last || Math.hypot(p.x - last.x, p.y - last.y) > 0.05) out.push(p);
  };
  for (const [, cmd, rest] of d.matchAll(/([MLQC])([^MLQC]*)/g)) {
    const n = rest!.split(/[\s,]+/).filter(Boolean).map(Number);
    const at = (k: number) => ({ x: n[2 * k]!, y: n[2 * k + 1]! });
    if (cmd === "M" || cmd === "L") add(at(0));
    else if (cmd === "Q") add(at(0));
    else {
      const [a, b, c, e] = [out[out.length - 1]!, at(0), at(1), at(2)];
      for (let s = 1; s <= 16; s++) {
        const t = s / 16;
        const u = 1 - t;
        add({ x: u * u * u * a.x + 3 * u * u * t * b.x + 3 * u * t * t * c.x + t * t * t * e.x, y: u * u * u * a.y + 3 * u * u * t * b.y + 3 * u * t * t * c.y + t * t * t * e.y });
      }
    }
  }
  // a rounded corner ends before and starts after its corner point: points on a straight run are left out
  return out.filter((p, k) => {
    const a = out[k - 1];
    const b = out[k + 1];
    if (!a || !b) return true;
    const cross = (p.x - a.x) * (b.y - a.y) - (p.y - a.y) * (b.x - a.x);
    const dot = (p.x - a.x) * (b.x - p.x) + (p.y - a.y) * (b.y - p.y);
    return Math.abs(cross) > 0.5 || dot < 0;
  });
}

function elements(i: BoardItem, refs: Record<string, CardRef>, byId: ReadonlyMap<string, BoardItem>): Element[] {
  const box = { x: i.x, y: i.y, w: i.w, h: i.h };
  switch (i.kind) {
    case "frame": {
      const label: Element[] = i.text.trim() ? [{ type: "shape", geom: "none", x: i.x, y: i.y - 24, w: i.w, h: 22, text: { paras: plain(i.text), size: 14, bold: true, color: EDGE } }] : [];
      return [{ type: "shape", id: i.id, geom: "round", radius: 10, ...box, fill: "#fafafa", line: SOFT }, ...label];
    }
    case "sticky":
      return [{ type: "shape", id: i.id, geom: "rect", ...box, fill: fill(i.color), text: words(i) }];
    case "shape": {
      const more = moreShapeOf(i);
      const at = iconPlace(i);
      const ink = LINE_COLORS[i.style.lineColor ?? ""] ?? INK;
      const icon: Element[] = at && typeof i.style.icon === "string" ? [{ type: "picture", name: "", svg: `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="256" viewBox="0 0 ${at.size} ${at.size}">${iconSvg(i.style.icon, 0, 0, at.size, ink)}</svg>`, x: i.x + at.x, y: i.y + at.y, w: at.size, h: at.size }] : [];
      const said = words(i);
      if (isIconItem(i)) {
        const room = textRoom(i)!;
        return [...icon, ...(said ? [{ type: "shape", geom: "none", x: i.x, y: i.y + room.y, w: i.w, h: room.h, text: said } as const] : [])];
      }
      const text = said && at ? { ...said, valign: "bottom" as const } : said;
      const look = { ...box, fill: fill(i.color, "white"), line: EDGE };
      if (more === "person") {
        // PowerPoint has no such shape: a head and a body
        const room = textRoom(i)!;
        const d = Math.min(i.w * 0.44, i.h * 0.4);
        const top = d + i.h * 0.04;
        return [
          { type: "shape", geom: "ellipse", ...look, x: i.x + (i.w - d) / 2, w: d, h: d },
          { type: "shape", id: i.id, geom: "round", radius: Math.min(i.w / 2, (i.h - top) * 0.45), ...look, y: i.y + top, h: i.h - top, text: text && { ...text, inset: Math.max(2, room.y - top) / 2 } },
          ...icon,
        ];
      }
      const kind = i.style.shape ?? "rect";
      // a shape from a newer version is a rectangle here, as on the board
      const geom = more ?? (kind === "ellipse" || kind === "diamond" ? kind : "round");
      return [{ type: "shape", id: i.id, geom, ...look, text }, ...icon];
    }
    case "text":
      return [{ type: "shape", id: i.id, geom: "none", ...box, text: words(i) }];
    case "card": {
      const r = refs[`${i.ref_type}:${i.ref_id}`];
      const title = r?.title ?? "";
      const size = fitInBox(title, Math.max(10, i.w - 24), Math.max(10, i.h - 36), 14, true).size;
      const head = i.ref_type === "task" ? `Task · ${r?.status ?? ""}` : "Note";
      return [
        { type: "shape", id: i.id, geom: "round", ...box, fill: "#ffffff", line: SOFT },
        { type: "shape", geom: "none", x: i.x, y: i.y + 4, w: i.w, h: 20, text: { paras: plain(head), size: 11, color: "#8b8b93", inset: 4 } },
        { type: "shape", geom: "none", x: i.x, y: i.y + 22, w: i.w, h: Math.max(10, i.h - 24), text: { paras: plain(title), size, bold: true, color: INK, inset: 6 } },
      ];
    }
    case "table": {
      const rows = parseTable(i.text);
      return [{ type: "table", ...box, rows, widths: columnFractions(i.style.colWidths, rows[0]!.length), header: i.style.header !== false, header_fill: fill(i.color, "gray") }];
    }
    case "image":
      return i.text ? [{ type: "picture", name: i.text, ...box }] : [];
    case "drawing": {
      const sx = i.w / (i.style.vw || i.w || 1);
      const sy = i.h / (i.style.vh || i.h || 1);
      const points = i.text.split(" ").map((p): [number, number] => {
        const [x, y] = p.split(",").map(Number);
        return [i.x + x! * sx, i.y + y! * sy];
      });
      return [{ type: "line", points: points.filter((p) => p.every(Number.isFinite)), color: /^#[0-9a-f]{6}$/i.test(i.color ?? "") ? i.color! : EDGE, width: i.style.stroke ?? 3, ...(isMarker(i) && { opacity: 0.45 }) }];
    }
    case "connector": {
      const s = arrowShape(i, byId);
      if (!s) return [];
      const look = arrowLook(i);
      const points = (s.straight ? [s.from, s.to] : pathPoints(s.d)).map((p): [number, number] => [p.x, p.y]);
      const line: Element = { type: "line", arrow: true, points, color: look.color ?? EDGE, width: look.width, dash: !!look.dash, start_arrow: look.start, end_arrow: look.end, ...(i.from_id && { from: i.from_id }), ...(i.to_id && { to: i.to_id }) };
      if (!i.text.trim()) return [line];
      const w = textWidth(i.text, 12) + 16;
      return [line, { type: "shape", label: true, geom: "none", x: s.mid.x - w / 2, y: s.mid.y - 22, w, h: 18, ...(!s.straight && { fill: "#ffffff" }), text: { paras: plain(i.text), size: 12, color: EDGE, align: "center" } }];
    }
    default:
      return [];
  }
}

const within = (s: Box, p: Point) => p.x >= s.x && p.x <= s.x + s.w && p.y >= s.y && p.y <= s.y + s.h;

/** What belongs on a slide: the items whose middle is in the frame, and the arrows that run between them. */
function onSlide(items: BoardItem[], frame: Box, frameId: string): BoardItem[] {
  const boxes = items.filter((i) => i.id !== frameId && i.kind !== "connector" && i.kind !== "comment" && within(frame, { x: i.x + i.w / 2, y: i.y + i.h / 2 }));
  const ids = new Set(boxes.map((i) => i.id));
  const byId = new Map(items.map((i) => [i.id, i]));
  const arrows = items.filter((c) => {
    if (c.kind !== "connector") return false;
    const s = arrowShape(c, byId);
    if (!s) return false;
    return (["from", "to"] as const).every((e) => {
      const id = e === "from" ? c.from_id : c.to_id;
      return id ? ids.has(id) || id === frameId : within(frame, s[e]);
    });
  });
  return [...boxes, ...arrows];
}

/** One slide per frame in the order of the slide list, skipped ones left out; without frames the whole board on one. */
export function boardDeck(items: BoardItem[], refs: Record<string, CardRef>, title: string, withNotes = false): Deck {
  return withFont(EXPORT_FONT, () => {
    const all = slides(items);
    const shown = all.filter((s) => !s.skip);
    if (all.length && !shown.length) throw new Error("every slide is skipped. Open the slide list and take one back in");
    if (!shown.length) throw new Error("the board is empty");
    const byId = new Map(items.map((i) => [i.id, i]));
    const order = (list: BoardItem[]) => [...list].sort((a, b) => Number(b.kind === "frame") - Number(a.kind === "frame") || a.z - b.z);
    return {
      title,
      slides: shown.map((s) => {
        const list = order(s.id ? onSlide(items, s, s.id) : items);
        const made = list.flatMap((i) => elements(i, refs, byId));
        // arrows are tied to shapes by their number, so the shapes are written first
        const layer = (e: Element) => (e.type === "line" ? 1 : e.type === "shape" && e.label ? 2 : 0);
        const drawn = [...made].sort((a, b) => layer(a) - layer(b));
        const notes = withNotes && s.id ? byId.get(s.id)?.style.notes : undefined;
        const bb = s.id ? s : (bounds(items) ?? s);
        return { title: s.title, box: { x: bb.x, y: bb.y, w: bb.w, h: bb.h }, items: drawn, ...(typeof notes === "string" && notes.trim() && { notes }) };
      }),
    };
  });
}
