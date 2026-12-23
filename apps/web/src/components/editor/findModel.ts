/**
 * Finding text in an open note (B-153). The text of one line is its letters as they stand on the screen: formatting does
 * not break it up, so a hit may run over bold, a link or a colour. What is not shown as letters (the chip of a tied
 * task, the `[!tip]` of a callout, a picture) is not found. A block kept as written is searched in its source.
 */
import type { Node as PMNode, Schema } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { TASK_HREF, TASK_LABEL } from "../../lib/taskLinks";

export interface Hit {
  from: number;
  to: number;
  /** In a block kept as written: found, never replaced. */
  raw?: boolean;
}
export interface Query {
  text: string;
  matchCase: boolean;
  wholeWords: boolean;
}

const RAW = new Set(["rawMarkdown", "rawHtmlBlock"]);
const CALLOUT = /^\[![A-Za-z]+\][+-]?/;
const NONE = "\ufffc";

/** The line as a string with one letter per position. */
const lines = new WeakMap<PMNode, string>(); // a line that did not change is the same object
/** What was found in a line, for the search that found it: after a typed letter only its own line is searched again. */
const found = new WeakMap<PMNode, { key: string; spans: [number, number][] }>();
function lineOf(block: PMNode): string {
  let s = lines.get(block);
  if (s === undefined) {
    s = "";
    block.forEach((n) => {
      if (n.isText) {
        const task = n.text === TASK_LABEL && n.marks.some((m) => m.type.name === "link" && TASK_HREF.test(String(m.attrs.href)));
        s += task ? NONE.repeat(n.nodeSize) : n.text!.replace(/\u00a0/g, " ");
      } else s += n.type.name === "hardBreak" ? "\n" : NONE.repeat(n.nodeSize);
    });
    lines.set(block, s);
  }
  return s;
}

/** Lower case without changing the length (a few letters would grow). */
const lower = (s: string) => {
  const l = s.toLowerCase();
  if (l.length === s.length) return l;
  return [...s].map((c) => (c.toLowerCase().length === c.length ? c.toLowerCase() : c)).join("");
};
const WORD = /[\p{L}\p{N}\p{M}_]/u;
const wordAt = (s: string, i: number) => {
  if (i < 0 || i >= s.length) return false;
  const code = s.charCodeAt(i);
  const start = code >= 0xdc00 && code < 0xe000 ? i - 1 : i;
  return WORD.test(String.fromCodePoint(s.codePointAt(start)!));
};

/**
 * The same letter can be stored as one sign (é) or as two (e and an accent). Text is compared in one form (NFC); `at`
 * says where each place of that form is in the text as stored, and -1 inside a letter, where no hit may start or end.
 */
interface Folded {
  text: string;
  at: number[] | null;
}
const COMPOSED = /[\p{M}\u200d\u1100-\u11ff\ua960-\ua97f\ud7b0-\ud7ff\ud800-\udfff]/u;
let letters: Intl.Segmenter | null = null;
function fold(s: string): Folded {
  if (!COMPOSED.test(s) && s.normalize("NFC") === s) return { text: s, at: null };
  letters ??= new Intl.Segmenter();
  let text = "";
  const at: number[] = [];
  for (const { segment, index } of letters.segment(s)) {
    const one = segment.normalize("NFC");
    at.push(index);
    for (let i = 1; i < one.length; i++) at.push(-1);
    text += one;
  }
  at.push(s.length);
  return { text, at };
}

/** Where the query stands in a string (never overlapping), as [from, to] in the string as it is. */
export function occurrences(text: string, q: Query): [number, number][] {
  const folded = fold(text);
  const asked = q.text.replace(/\u00a0/g, " ").normalize("NFC");
  const needle = q.matchCase ? asked : lower(asked);
  if (!needle) return [];
  const { at } = folded;
  const hay = q.matchCase ? folded.text : lower(folded.text);
  const out: [number, number][] = [];
  for (let i = hay.indexOf(needle); i >= 0; ) {
    const end = i + needle.length;
    const from = at ? at[i]! : i;
    const to = at ? at[end]! : end;
    const whole = from >= 0 && to >= 0 && (!q.wholeWords || (!(wordAt(hay, i) && wordAt(hay, i - 1)) && !(wordAt(hay, end - 1) && wordAt(hay, end))));
    if (whole) out.push([from, to]);
    i = hay.indexOf(needle, whole ? end : i + 1);
  }
  return out;
}

export function findHits(doc: PMNode, q: Query): Hit[] {
  const hits: Hit[] = [];
  if (!q.text) return hits;
  const key = `${+q.matchCase}${+q.wholeWords}${q.text}`;
  doc.descendants((node, pos, parent, index) => {
    if (RAW.has(node.type.name)) {
      const source = String(node.attrs.raw).replace(/\u00a0/g, " ");
      for (let i = occurrences(source, q).length; i > 0; i--) hits.push({ from: pos, to: pos + node.nodeSize, raw: true });
      return false;
    }
    if (!node.isTextblock) return true;
    const title = index === 0 && parent?.type.name === "blockquote"; // the only line that may start with `[!tip]`
    let kept = found.get(node);
    if (kept?.key !== key + +title) {
      let line = lineOf(node);
      if (title) line = line.replace(CALLOUT, (m) => NONE.repeat(m.length));
      found.set(node, (kept = { key: key + +title, spans: occurrences(line, q) }));
    }
    for (const [from, to] of kept.spans) hits.push({ from: pos + 1 + from, to: pos + 1 + to });
    return false;
  });
  return hits;
}

/** Replace one hit in `tr`; the new words look as the first letter of the old ones did. */
export function replaceHit(schema: Schema, tr: Transaction, hit: Hit, text: string): Transaction {
  if (!text) return tr.delete(hit.from, hit.to);
  const marks = tr.doc.resolve(hit.from).nodeAfter?.marks ?? [];
  return tr.replaceWith(hit.from, hit.to, schema.text(text, marks));
}
