/** Text on the board: measuring, wrapping and fitting words into a box. One set of pure functions used by the canvas and by every
 *  export (SVG, PNG, PDF, note previews), so they agree. */
import type { BoardItem } from "./board";
import { textRoom } from "./boardShapes";
import { markRoom, type Para, parseFormat, type Run } from "./boardFormat";
import { FONTS, isFont } from "./textFormat";

/** The fonts an exported SVG (and so a PNG, a PDF or a note preview) is drawn and measured with. An exported image cannot use the
 *  page's web fonts, so it uses only fonts every system has; the same stack is used to measure, so lines never run past the box. */
export const EXPORT_FONT = 'system-ui, -apple-system, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif';
const DEFAULT_FONT = "Inter, system-ui, sans-serif";

let famCache: string | null = null;
let famOverride: string | null = null;
/** The font family the board's text is really drawn in (the page's computed font, so Settings choices and web fonts count). */
export function fontFamily(): string {
  if (famOverride) return famOverride;
  if (famCache === null) {
    try {
      famCache = (typeof document !== "undefined" && getComputedStyle(document.documentElement).fontFamily) || DEFAULT_FONT;
    } catch {
      famCache = DEFAULT_FONT;
    }
  }
  return famCache;
}
/** Run `fn` with text measured in `family` (the export measures with the fonts it draws with). */
export function withFont<T>(family: string, fn: () => T): T {
  const before = famOverride;
  famOverride = family;
  try {
    return fn();
  } finally {
    famOverride = before;
  }
}

let measureCtx: CanvasRenderingContext2D | null | undefined;
/** Width of a text in px at a font size (canvas when the browser has one, else an average glyph width). */
export function textWidth(s: string, size: number, bold: boolean | number = false, italic = false): number {
  if (measureCtx === undefined) {
    try {
      measureCtx = typeof document === "undefined" ? null : document.createElement("canvas").getContext("2d");
    } catch {
      measureCtx = null;
    }
  }
  if (measureCtx) {
    measureCtx.font = `${italic ? "italic " : ""}${bold ? `${bold === true ? 600 : bold} ` : ""}${size}px ${fontFamily()}`;
    const w = measureCtx.measureText(s).width;
    if (w > 0) return w;
  }
  return s.length * size * 0.56;
}

// ---- when the font changes (a web font finishes loading, or another font is chosen in Settings) the text is measured again
let epoch = 0;
const listeners = new Set<() => void>();
let watching = false;
const changed = () => {
  clearFitCache();
  epoch++;
  for (const l of listeners) l();
};
/** For useSyncExternalStore: re-render when text measurements may have changed. */
export function subscribeFont(cb: () => void): () => void {
  listeners.add(cb);
  if (!watching && typeof document !== "undefined") {
    watching = true;
    void document.fonts?.ready.then(changed);
    document.fonts?.addEventListener?.("loadingdone", changed);
    new MutationObserver(() => {
      const old = famCache;
      famCache = null;
      if (fontFamily() !== old) changed();
    }).observe(document.documentElement, { attributes: true, attributeFilter: ["style", "class", "data-font"] });
  }
  return () => void listeners.delete(cb);
}
export const fontEpoch = () => epoch;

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

/** Word-wrap `text` into lines no wider than `maxWidth` the way the board's `white-space: pre-wrap` does: spaces and indentation are kept,
 *  blank lines are kept, an over-long word is broken between characters (never inside an emoji), at most `maxLines` lines (the last ends in "…"). */
export function wrapText(text: string, maxWidth: number, size: number, maxLines = 99, measure: (s: string) => number = (s) => textWidth(s, size)): string[] {
  const lines: string[] = [];
  for (const para of text.split("\n")) {
    let line = "";
    for (const token of para.match(/\S+|\s+/g) ?? []) {
      if (/^\s/.test(token)) {
        line += token; // spaces hang at the end of a line and only count when a word follows
        continue;
      }
      let w = token;
      if (measure(w) > maxWidth) {
        // a word wider than the box: break it
        let g = graphemes(w);
        // only the start of a long word can fit on a line (no character is narrower than about 1.5 px): never measure all of it
        const reach = Math.ceil(maxWidth / 1.5) + 1;
        while (g.length > 1) {
          const head = g.length > reach ? g.slice(0, reach) : g;
          if (head === g && measure(g.join("")) <= maxWidth) break;
          const n = longestFit(head, maxWidth, measure);
          if (line.trim()) {
            lines.push(line.trimEnd());
            line = "";
          }
          lines.push(g.slice(0, n).join(""));
          g = g.slice(n);
          line = "";
        }
        w = g.join("");
      }
      const trial = line + w;
      if (measure(trial) <= maxWidth || !line.trim()) line = trial;
      else {
        lines.push(line.trimEnd());
        line = w;
      }
    }
    lines.push(line.trimEnd());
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
  /** Formatted text: its paragraphs, and for every line the paragraph it is in and its runs. */
  paras?: Para[];
  rich?: RichLine[];
}
export interface RichLine {
  para: Para;
  first: boolean;
  runs: Run[];
}
/** How heavy bold words are: in a text that is bold already they are heavier still. */
export const boldWeight = (bold: boolean) => (bold ? 800 : 700);

/** Shrink the font from `base` toward `min` until the wrapped text fits in w x h; if it never does, report `more`.
 *  Pure: depends only on its arguments (and the glyph widths of the measuring function). */
export function fitInBox(text: string, w: number, h: number, base: number, bold = false, min = FIT_MIN, measureAt: (size: number, bold: boolean) => (s: string) => number = (size, b) => (s) => textWidth(s, size, b)): Fit {
  const room = Math.max(1, w);
  return fitLines(!text.trim(), h, base, min, (size) => wrapText(text, room, size, Number.MAX_SAFE_INTEGER, measureAt(size, bold)));
}

function fitLines(empty: boolean, h: number, base: number, min: number, run: (size: number) => string[]): Fit {
  const make = (size: number, lines: string[]): Fit => {
    const lh = size * LINE_HEIGHT;
    const cap = Math.max(1, Math.floor((h + 0.5) / lh));
    const more = lines.length > cap;
    return { size, lines, shown: more ? cap : lines.length, more, height: lines.length * lh };
  };
  const fits = (l: string[], size: number) => l.length * size * LINE_HEIGHT <= h + 0.5;
  if (empty) return make(base, []);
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

/** Wrap one paragraph of runs into lines no wider than `room`, each word measured in its own weight. */
export function wrapRuns(runs: Run[], room: number, width: (s: string, r: Run) => number): Run[][] {
  const text = runs.map((r) => r.text).join("");
  /** The part of the runs from a to b. */
  const cut = (a: number, b: number): Run[] => {
    let at = 0;
    return runs.flatMap((r) => {
      const [s, e] = [Math.max(a, at) - at, Math.min(b, at + r.text.length) - at];
      at += r.text.length;
      return e > s ? [{ ...r, text: r.text.slice(s, e) }] : [];
    });
  };
  const measure = (a: number, b: number) => cut(a, b).reduce((n, r) => n + width(r.text, r), 0);
  const out: Run[][] = [];
  let from = 0; // the line that is being filled: from..to
  let to = 0;
  let used = 0;
  for (const m of text.matchAll(/(\s*)(\S+)/g)) {
    let word = m.index + m[1]!.length;
    const end = word + m[2]!.length;
    const gap = measure(to, word);
    let w = measure(word, end);
    if (used + gap + w > room && text.slice(from, to).trim()) {
      out.push(cut(from, to));
      from = word;
      used = 0;
    } else used += gap;
    while (w > room) {
      // a word wider than the box: break it between characters
      const g = graphemes(text.slice(word, Math.min(end, word + Math.ceil(room / 1.5) + 1)));
      if (g.length < 2) break;
      const n = g.slice(0, longestFit(g, room, (s) => measure(word, word + s.length))).join("").length;
      if (text.slice(from, word).trim()) out.push(cut(from, word));
      out.push(cut(word, word + n));
      word += n;
      from = word;
      used = 0;
      w = measure(word, end);
    }
    used += w;
    to = end;
  }
  if (from < text.length || !out.length) out.push(cut(from, to));
  return out;
}

/** `fitInBox` for an item's text, which may be formatted. */
function fitText(text: string, w: number, h: number, base: number, bold: boolean): Fit {
  const paras = parseFormat(text);
  if (!paras) return fitInBox(text, w, h, base, bold);
  let rich: RichLine[] = [];
  const run = (size: number) => {
    rich = paras.flatMap((para) => wrapRuns(para.runs, Math.max(1, w - markRoom(para) * size), (s, r) => textWidth(s, size, r.bold ? boldWeight(bold) : bold, r.italic)).map((runs, n) => ({ para, first: n === 0, runs })));
    return rich.map((l) => l.runs.map((r) => r.text).join(""));
  };
  const fit = fitLines(false, h, base, FIT_MIN, run);
  run(fit.size); // the last size tried is not always the one that was chosen
  return { ...fit, paras, rich };
}

type Styled = Pick<BoardItem, "style">;
/** The size that was chosen. Plain text ignored `size` (it only became heavier), and boards made then must look the same: its size
 *  is a setting of its own. */
export const sizeOf = (i: Styled) => (["s", "m", "l", "xl"] as const).find((s) => s === (i.style.textSize ?? i.style.size)) ?? "m";
/** The text's room inside an item and its starting font size, as the board's CSS draws it. */
export function textSpec(i: Pick<BoardItem, "kind" | "w" | "h" | "style">): { w: number; h: number; base: number; bold: boolean; centre: boolean; inset: number } {
  const size = sizeOf(i);
  const base = size === "xl" ? 32 : i.kind === "text" && (size === "m" || !i.style.textSize) ? 17 : size === "s" ? 12 : size === "l" ? 22 : 15;
  const bold = size === "l" || size === "xl"; // the CSS sets weight 600 for these on every kind
  if (i.kind === "shape") {
    const room = textRoom(i);
    if (room) {
      const inset = i.style.shape === "icon" ? 0 : 6;
      // below an icon there is little height to give away
      return { w: Math.max(10, room.w - inset * 2), h: Math.max(10, room.h - (i.style.icon ? 0 : inset * 2)), base, bold, centre: true, inset };
    }
    const shape = i.style.shape ?? "rect";
    // an ellipse or a diamond is narrower than its box: only the rectangle inside the curve is usable
    const k = shape === "ellipse" ? Math.SQRT1_2 : shape === "diamond" ? 0.5 : 1;
    const inset = shape === "rect" ? 9.5 : shape === "ellipse" ? 6 : 4;
    return { w: Math.max(10, i.w * k - inset * 2), h: Math.max(10, i.h * k - inset * 2), base, bold, centre: true, inset };
  }
  const inset = i.kind === "sticky" ? 12 : 0;
  return { w: Math.max(10, i.w - inset * 2), h: Math.max(10, i.h - inset * 2), base, bold, centre: false, inset };
}

/** Where the text of an item was set to be; null: where its kind has it (a shape in the middle, everything else at the start). */
export const alignOf = (i: Styled) => (["left", "center", "right"] as const).find((a) => a === i.style.align) ?? null;
/** Where its text is now. */
export const alignNow = (i: Pick<BoardItem, "kind" | "style" | "text">) => alignOf(i) ?? defaultAlign(i);
export const defaultAlign = (i: Pick<BoardItem, "kind" | "text">) => (i.kind === "shape" ? "center" : textDir(i.text) === "rtl" ? "right" : "left");
/** The same from top to bottom. */
export const defaultValign = (i: Pick<BoardItem, "kind">) => (i.kind === "shape" ? "middle" : "top");
export const valignNow = (i: Pick<BoardItem, "kind" | "style">) => (["top", "middle", "bottom"] as const).find((a) => a === i.style.valign) ?? defaultValign(i);
/** The font that was chosen for an item; null: the usual one. */
export const fontOf = (i: Styled) => (isFont(i.style.font) && i.style.font !== "sans" ? i.style.font : null);
/** The text settings of an item, for a new one that is to look like it. */
export const textLook = ({ style: s }: Styled): BoardItem["style"] =>
  Object.fromEntries((["size", "textSize", "font", "textColor", "align", "valign"] as const).filter((k) => s[k]).map((k) => [k, s[k]]));
const stackOf = (i: Styled) => FONTS.find((f) => f.id === fontOf(i))?.stack;
/** Measure and lay out with the item's own font. */
export const inFont = <T,>(i: Styled, fn: () => T): T => {
  const stack = stackOf(i);
  return stack ? withFont(stack, fn) : fn();
};

const fitCache = new Map<string, Map<string, Fit>>();
let fitCount = 0;
/** Forget every measured layout (the font changed, or a locked board's text was wiped). */
export function clearFitCache(): void {
  fitCache.clear();
  fitCount = 0;
}
/** How the text of a sticky, shape or text item is laid out: cached by text, size and box, so panning, dragging
 *  and re-rendering a board of thousands of items never measure text again. */
export function fitItemText(i: Pick<BoardItem, "kind" | "w" | "h" | "style" | "text">): Fit {
  const sig = `${fontOf(i) ?? fontFamily()}|${i.kind}|${i.style.shape ?? ""}|${i.style.icon ? 1 : 0}|${i.style.size ?? ""}|${i.style.textSize ?? ""}|${Math.round(i.w)}|${Math.round(i.h)}`;
  let per = fitCache.get(i.text);
  const hit = per?.get(sig);
  if (hit) return hit;
  if (fitCount > 20_000) {
    fitCache.clear();
    fitCount = 0;
    per = undefined;
  }
  const sp = textSpec({ ...i, w: Math.round(i.w), h: Math.round(i.h) });
  const fit = inFont(i, () => fitText(i.text, sp.w, sp.h, sp.base, sp.bold));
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
  const need = inFont(i, () => fitText(i.text, sp.w, Number.MAX_SAFE_INTEGER, sp.base, sp.bold)).height;
  if (i.kind === "shape" && i.style.shape === "icon") return null; // its words stand below the icon, in a strip of their own
  let h: number;
  if (textRoom(i)) {
    // the room is not a fixed part of the height: taller until the words have theirs
    for (h = Math.ceil(i.h); h < MAX_GROWN_HEIGHT && textSpec({ ...i, h }).h < need + 2; ) h += 4;
  } else {
    const k = i.kind === "shape" ? (i.style.shape === "ellipse" ? Math.SQRT1_2 : i.style.shape === "diamond" ? 0.5 : 1) : 1;
    h = Math.min(MAX_GROWN_HEIGHT, Math.ceil((need + sp.inset * 2 + 2) / k));
  }
  return h > i.h ? { h } : null;
}
const MAX_GROWN_HEIGHT = 6000;

