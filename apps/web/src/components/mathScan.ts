// Maths in notes (B-042): finding `$inline$` and `$$display$$` ranges in plain text, plus the Markdown glue
// (a markdown-it rule that keeps maths source raw on load, and the matching text serialiser) so backslashes
// and underscores inside maths survive a save/load round trip unescaped, exactly as Obsidian writes them.
import type { Node as PMNode } from "@tiptap/pm/model";
import { escapeText } from "./noteText";

export interface MathRange {
  /** Offsets of the whole source including its `$` delimiters. */
  from: number;
  to: number;
  display: boolean;
  /** The TeX between the delimiters (display maths is trimmed). */
  tex: string;
}

/** Placeholders for text that must never be part of maths: code, marked text and non-text nodes. */
const OPAQUE = /[\u0000￼]/;

/** Index of the next unescaped `needle` at or after `from` (`\$` does not count), or -1. */
function indexOfUnescaped(s: string, needle: string, from: number): number {
  for (let i = from; i < s.length; i++) {
    if (s[i] === "\\") i++;
    else if (s.startsWith(needle, i)) return i;
  }
  return -1;
}

/**
 * The maths starting exactly at `s[i]` (which must be an unescaped `$`), or null.
 * Inline: the opening `$` is not followed by whitespace, the closing `$` is not preceded by whitespace and not
 * followed by a digit (so "costs $5 and $10" stays text). Display: `$$ … $$`, may contain newlines.
 */
export function matchMathAt(s: string, i: number): MathRange | null {
  if (s[i] !== "$") return null;
  if (s[i + 1] === "$") {
    const j = indexOfUnescaped(s, "$$", i + 2);
    if (j < 0) return null;
    const tex = s.slice(i + 2, j).trim();
    return tex && !OPAQUE.test(tex) ? { from: i, to: j + 2, display: true, tex } : null;
  }
  const next = s[i + 1];
  if (next === undefined || /\s/.test(next)) return null;
  const j = indexOfUnescaped(s, "$", i + 1);
  if (j < 0) return null;
  const tex = s.slice(i + 1, j);
  if (/\s$/.test(tex) || /\d/.test(s[j + 1] ?? "") || /\n/.test(tex) || OPAQUE.test(tex)) return null;
  return { from: i, to: j + 1, display: false, tex };
}

/** All maths ranges in a run of text, left to right, never overlapping. */
export function findMath(text: string): MathRange[] {
  const out: MathRange[] = [];
  for (let i = 0; i < text.length; ) {
    const c = text[i];
    if (c === "\\") i += 2;
    else if (c === "$") {
      const m = matchMathAt(text, i);
      if (m) {
        out.push(m);
        i = m.to;
      } else i += text[i + 1] === "$" ? 2 : 1;
    } else i++;
  }
  return out;
}

/**
 * A textblock's inline content as one string whose offsets line up with document positions: plain text as is;
 * code, marked text and non-text nodes become placeholders so they can never be maths.
 */
export function inlineText(block: PMNode): string {
  let s = "";
  block.forEach((child) => {
    if (child.isText) s += child.marks.length ? "\u0000".repeat(child.nodeSize) : child.text!;
    else s += "￼".repeat(child.nodeSize);
  });
  return s;
}

// ---------------------------------------------------------------- Markdown glue

interface InlineState {
  src: string;
  pos: number;
  posMax: number;
  push: (type: string, tag: string, nesting: number) => { content: string };
}
interface MarkdownIt {
  inline: { ruler: { before: (before: string, name: string, fn: (state: InlineState, silent: boolean) => boolean) => void } };
}

/** markdown-it rule: `$…$`, `$$…$$` and `\$` pass through as raw text (no emphasis, no backslash escapes inside). */
function mathRule(state: InlineState, silent: boolean): boolean {
  const { src, pos } = state;
  if (src[pos] === "\\" && src[pos + 1] === "$") {
    if (!silent) state.push("text", "", 0).content = "\\$";
    state.pos += 2;
    return true;
  }
  if (src[pos] !== "$") return false;
  const m = matchMathAt(src.slice(0, state.posMax), pos);
  if (!m) return false;
  if (!silent) state.push("text", "", 0).content = src.slice(m.from, m.to);
  state.pos = m.to;
  return true;
}

const patched = new WeakSet<object>();
/** Register the rule once per markdown-it instance (tiptap-markdown calls setup on every parse). */
export function setupMathParsing(md: MarkdownIt): void {
  if (patched.has(md)) return;
  patched.add(md);
  md.inline.ruler.before("escape", "note_math", mathRule);
}

export interface TextPiece {
  text: string;
  math: boolean;
}

/** Cut `text.slice(a, b)` into pieces that are inside or outside the maths `ranges`. */
export function splitByMath(text: string, ranges: MathRange[], a: number, b: number): TextPiece[] {
  const out: TextPiece[] = [];
  let at = a;
  for (const r of ranges) {
    if (r.to <= at) continue;
    if (r.from >= b) break;
    if (r.from > at) out.push({ text: text.slice(at, r.from), math: false });
    const end = Math.min(r.to, b);
    out.push({ text: text.slice(Math.max(r.from, at), end), math: true });
    at = end;
  }
  if (at < b) out.push({ text: text.slice(at, b), math: false });
  return out;
}

const cache = new WeakMap<PMNode, { text: string; ranges: MathRange[]; starts: number[] }>();

function blockInfo(block: PMNode) {
  let hit = cache.get(block);
  if (!hit) {
    const text = inlineText(block);
    const starts: number[] = [];
    let at = 0;
    block.forEach((child) => {
      starts.push(at);
      at += child.nodeSize;
    });
    hit = { text, ranges: findMath(text), starts };
    cache.set(block, hit);
  }
  return hit;
}

interface TextState {
  text: (text: string, escape?: boolean) => void;
  atBlockStart?: boolean;
  inAutolink?: boolean;
}

/**
 * tiptap-markdown serialiser for text nodes: like the stock one, except text inside maths (and a literal `\$`)
 * is written unescaped, so `$x_1 \\ y$` is stored as typed and Obsidian reads it as is.
 */
export function serializeText(state: TextState, node: PMNode, parent: PMNode, index: number): void {
  if (state.inAutolink) return state.text(node.text ?? "", false); // <https://…> is written as is
  let first = true;
  const plain = (t: string) => {
    state.text(escapeText(t, { startOfLine: first && !!state.atBlockStart }), false);
    first = false;
  };
  if (!parent.isTextblock) return plain(node.text ?? "");
  const { text, ranges, starts } = blockInfo(parent);
  const a = starts[index] ?? 0;
  const real = node.text ?? ""; // the flat text has placeholders for marked text, so take the content from the node
  let at = 0;
  for (const piece of splitByMath(text, ranges, a, a + node.nodeSize)) {
    const chunk = real.slice(at, at + piece.text.length);
    at += piece.text.length;
    if (piece.math) (state.text(chunk, false), (first = false));
    else chunk.split(/(\\\$)/).forEach((part) => (part === "\\$" ? state.text(part, false) : part && plain(part)));
  }
}

/**
 * Is `offset` inside maths in this block's text, or inside a `$…` the person is still typing (an opening `$`
 * with no closing one yet)? Typography input rules must not run there: `^2` → `²` or `1/2` → `½` would corrupt TeX.
 */
export function inMathAt(text: string, offset: number): boolean {
  const ranges = findMath(text);
  if (ranges.some((r) => offset > r.from && offset < r.to)) return true;
  let open = -1;
  for (let i = 0; i < offset; i++) {
    if (text[i] === "\\") i++;
    else if (text[i] === "$" && !ranges.some((r) => i >= r.from && i < r.to)) open = open < 0 && i + 1 < text.length && !/[\s\d]/.test(text[i + 1]!) ? i : -1; // "$5" is money until it is closed
  }
  return open >= 0;
}
