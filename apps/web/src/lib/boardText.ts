/** Text on the board: measuring, wrapping and fitting words into a box. One set of pure functions used by the canvas and by every
 *  export (SVG, PNG, PDF, note previews), so they agree. */
import type { BoardItem } from "./board";

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width of a text in px at a font size (canvas when the browser has one, else an average glyph width). */
export function textWidth(s: string, size: number, bold = false): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  if (measureCtx) {
    measureCtx.font = `${bold ? "600 " : ""}${size}px Inter, system-ui, sans-serif`;
    const w = measureCtx.measureText(s).width;
    if (w > 0) return w;
  }
  return s.length * size * 0.56;
}

let segmenter: { segment(s: string): Iterable<{ segment: string }> } | null | undefined;
/** The visible characters of a string (an emoji, a flag or a letter with its accents is one). Never splits a surrogate pair. */
function graphemes(s: string): string[] {
  if (segmenter === undefined) {
    const I = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => { segment(s: string): Iterable<{ segment: string }> } }).Segmenter;
    segmenter = I ? new I(undefined, { granularity: "grapheme" }) : null;
  }
  return segmenter ? Array.from(segmenter.segment(s), (x) => x.segment) : Array.from(s);
}

/** Longest start of `g` (at least one character) that is no wider than `maxWidth`, by bisection (a 10,000-character word stays fast). */
function longestFit(g: string[], maxWidth: number, measure: (s: string) => number): number {
  let lo = 1;
  let hi = g.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(g.slice(0, mid).join("")) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** Word-wrap `text` into lines no wider than `maxWidth`; breaks over-long words (between characters, never inside an emoji); at most `maxLines`, the last one ending in "…". Blank lines are kept. */
export function wrapText(text: string, maxWidth: number, size: number, maxLines = 99, measure: (s: string) => number = (s) => textWidth(s, size)): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const word of para.split(/\s+/).filter(Boolean)) {
      let w = word;
      if (measure(w) > maxWidth) {
        // a word wider than the box: break it
        let g = graphemes(w);
        while (g.length > 1 && measure(g.join("")) > maxWidth) {
          const n = longestFit(g, maxWidth, measure);
          if (line) {
            lines.push(line);
            line = "";
          }
          lines.push(g.slice(0, n).join(""));
          g = g.slice(n);
        }
        w = g.join("");
      }
      const trial = line ? `${line} ${w}` : w;
      if (measure(trial) <= maxWidth || !line) line = trial;
      else {
        lines.push(line);
        line = w;
      }
    }
    lines.push(line);
  }
  if (lines.length > maxLines) {
    const cut = lines.slice(0, maxLines);
    cut[maxLines - 1] = ellipsize(cut[maxLines - 1]!, maxWidth, measure);
    return cut;
  }
  return lines;
}

/** `line` with a trailing "…" that still fits `maxWidth`. */
export function ellipsize(line: string, maxWidth: number, measure: (s: string) => number): string {
  const g = graphemes(line.replace(/\s+$/, ""));
  if (measure(`${g.join("")}…`) <= maxWidth) return `${g.join("")}…`;
  let lo = 0;
  let hi = g.length;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (measure(`${g.slice(0, mid).join("")}…`) <= maxWidth) lo = mid;
    else hi = mid - 1;
  }
  return `${g.slice(0, lo).join("").replace(/\s+$/, "")}…`;
}

/** "rtl" when the first letter with a direction is Hebrew, Arabic, Syriac, Thaana or similar (as the browser's dir="auto" decides). */
export function textDir(text: string): "ltr" | "rtl" {
  const m = /[\p{L}]/u.exec(text);
  return m && /[\u0590-\u08FF\uFB1D-\uFDFF\uFE70-\uFEFF]/.test(m[0]) ? "rtl" : "ltr";
}

// ---- fitting text into a box (one function for the canvas and every export, so they agree)

/** Line height as a multiple of the font size (the same as the board's CSS). */
export const LINE_HEIGHT = 1.35;
/** The smallest size the text is shrunk to; below it a "more" sign is shown instead. */
export const FIT_MIN = 10;

export interface Fit {
  /** The font size that was used (the chosen size, or smaller to fit). */
  size: number;
  /** Every line at that size. */
  lines: string[];
  /** How many lines fit in the box (all of them unless `more`). */
  shown: number;
  /** The text does not fit even at the smallest size: show a sign and let the user see the rest. */
  more: boolean;
  /** Height of all lines at that size. */
  height: number;
}

/** Shrink the font from `base` toward `min` until the wrapped text fits in w x h; if it never does, report `more`.
 *  Pure: depends only on its arguments (and the glyph widths of the measuring function). */
export function fitInBox(text: string, w: number, h: number, base: number, bold = false, min = FIT_MIN, measureAt: (size: number, bold: boolean) => (s: string) => number = (size, b) => (s) => textWidth(s, size, b)): Fit {
  const room = Math.max(1, w);
  const run = (size: number): string[] => wrapText(text, room, size, Number.MAX_SAFE_INTEGER, measureAt(size, bold));
  const make = (size: number, lines: string[]): Fit => {
    const lh = size * LINE_HEIGHT;
    const cap = Math.max(1, Math.floor((h + 0.5) / lh));
    const more = lines.length > cap;
    return { size, lines, shown: more ? cap : lines.length, more, height: lines.length * lh };
  };
  const fits = (l: string[], size: number) => l.length * size * LINE_HEIGHT <= h + 0.5;
  if (!text.trim()) return make(base, []);
  base = Math.max(base, min);
  const top = run(base);
  if (fits(top, base)) return make(base, top);
  const low = run(min);
  if (!fits(low, min)) return make(min, low);
  // the biggest whole size that fits lies between: bisect
  let lo = min;
  let hi = base - 1;
  let best = low;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const l = run(mid);
    if (fits(l, mid)) {
      lo = mid;
      best = l;
    } else hi = mid - 1;
  }
  return make(lo, best);
}

/** The text's room inside an item and its starting font size, as the board's CSS draws it. */
export function textSpec(i: Pick<BoardItem, "kind" | "w" | "h" | "style">): { w: number; h: number; base: number; bold: boolean; centre: boolean; inset: number } {
  const size = i.style.size ?? "m";
  const base = i.kind === "text" ? 17 : size === "s" ? 12 : size === "l" ? 22 : 15;
  const bold = i.kind !== "text" && size === "l";
  if (i.kind === "shape") {
    const shape = i.style.shape ?? "rect";
    // an ellipse or a diamond is narrower than its box: only the rectangle inside the curve is usable
    const k = shape === "ellipse" ? Math.SQRT1_2 : shape === "diamond" ? 0.5 : 1;
    const inset = shape === "rect" ? 9.5 : shape === "ellipse" ? 6 : 4;
    return { w: Math.max(10, i.w * k - inset * 2), h: Math.max(10, i.h * k - inset * 2), base, bold, centre: true, inset };
  }
  const inset = i.kind === "sticky" ? 12 : 0;
  return { w: Math.max(10, i.w - inset * 2), h: Math.max(10, i.h - inset * 2), base, bold, centre: false, inset };
}

const fitCache = new Map<string, Map<string, Fit>>();
let fitCount = 0;
/** How the text of a sticky, shape or text item is laid out: cached by text, size and box, so panning, dragging
 *  and re-rendering a board of thousands of items never measure text again. */
export function fitItemText(i: Pick<BoardItem, "kind" | "w" | "h" | "style" | "text">): Fit {
  const sig = `${i.kind}|${i.style.shape ?? ""}|${i.style.size ?? ""}|${Math.round(i.w)}|${Math.round(i.h)}`;
  let per = fitCache.get(i.text);
  const hit = per?.get(sig);
  if (hit) return hit;
  if (fitCount > 20_000) {
    fitCache.clear();
    fitCount = 0;
    per = undefined;
  }
  const sp = textSpec({ ...i, w: Math.round(i.w), h: Math.round(i.h) });
  const fit = fitInBox(i.text, sp.w, sp.h, sp.base, sp.bold);
  if (!per) fitCache.set(i.text, (per = new Map()));
  per.set(sig, fit);
  fitCount++;
  return fit;
}

/** The height (and so the box) at which the item's text would show in full at its chosen size, or null when it already does. */
export function growToFit(i: BoardItem): { h: number } | null {
  if (!(i.kind === "sticky" || i.kind === "shape" || i.kind === "text") || !i.text.trim()) return null;
  const sp = textSpec(i);
  const now = fitItemText(i);
  if (!now.more && now.size >= sp.base) return null;
  const need = fitInBox(i.text, sp.w, Number.MAX_SAFE_INTEGER, sp.base, sp.bold).height;
  const k = i.kind === "shape" ? (i.style.shape === "ellipse" ? Math.SQRT1_2 : i.style.shape === "diamond" ? 0.5 : 1) : 1;
  const h = Math.min(MAX_GROWN_HEIGHT, Math.ceil((need + sp.inset * 2 + 2) / k));
  return h > i.h ? { h } : null;
}
const MAX_GROWN_HEIGHT = 6000;

