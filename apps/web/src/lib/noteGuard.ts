import { mapPictures } from "./mdLinks";
import { createDocument, Editor } from "@tiptap/core";
import type { EditorState } from "@tiptap/pm/state";
import { encodeRaw, END_LINE, RAW_PREFIX, START_LINE } from "../components/noteRawMarkdown";
import { joinBlanks, keepTags } from "./noteFormats";
import { noteExtensions } from "./noteMarkdown";

/**
 * Opening a note must never rewrite what other tools read. The editor holds most Markdown exactly, and a few
 * constructs in an equivalent form (setext headings become `#`, `~~~` fences become ```). Anything else it would change
 * (a table row with more cells than its header, `- [-]` task statuses, `\(maths\)`, `<br>`, footnote continuations,
 * tab-indented outlines, `1)` lists, bare URLs with brackets…) is found here, block by block, by actually reading that
 * block as a headless editor would and saving it again. A block that does not come back the same (or in an accepted
 * equivalent form that is itself stable) is handed to the editor as a "raw block": its source, kept as written.
 */

type Tok = { type: string; level: number; map: [number, number] | null; nesting: number };
interface Parser {
  md: { parse: (src: string, env: object) => Tok[] };
}
interface MdStorage {
  parser: Parser & { parse: (src: string) => string };
  serializer: { serialize: (doc: unknown) => string };
}

let headless: Editor | null = null;
function guardEditor(): Editor {
  headless ??= new Editor({ extensions: noteExtensions(), content: "" });
  return headless;
}
/**
 * The block as the editor would save it after opening it: what `setContent` and `getMarkdown` do (the same parser,
 * schema, plugins that add to what was set, and serializer), without drawing it; drawing each block took most of the
 * time of the check. The state goes on from block to block, as the drawn editor's did: what a plugin adds can depend
 * on what was there before (an empty quote or code block is dropped or kept by where the cursor was).
 */
let held: EditorState | null = null;
const roundTrip = (e: Editor, src: string) => {
  const { parser, serializer } = (e.storage as unknown as { markdown: MdStorage }).markdown;
  const content = createDocument(parser.parse(src), e.schema, {}, { errorOnInvalidContent: e.options.enableContentCheck });
  const before = held ?? e.state;
  held = before.apply(before.tr.replaceWith(0, before.doc.content.size, content).setMeta("preventUpdate", true));
  return serializer.serialize(held.doc).replace(/\s+$/, "");
};

// ---- what counts as "the same": rewrites that change layout, not meaning

/** Trailing blanks are layout, except two or more spaces before more text: that is a hard break, kept as two spaces. */
const trimLines = (s: string) =>
  s
    .split("\n")
    .map((l, i, all) => (/\S {2,}$/.test(l) && i + 1 < all.length && all[i + 1]!.trim() ? l.replace(/ +$/, "  ").replace(/\t+ *$/, "") : l.replace(/[ \t]+$/, "")))
    .join("\n");

const MARKER = /^([ \t]*)([-*+]|\d{1,9}[.)])[ \t]+/;
const indentWidth = (ws: string) => ws.replace(/\t/g, "    ").length;

/** A tight list written with 4-space or tab indents (Notion, Logseq, Bear), and lines continued without an indent, in the editor's two-space form. */
function canonList(lines: string[]): string[] {
  if (!lines.length || !MARKER.test(lines[0]!) || lines.some((l) => !l.trim() || /^\s*(```|~~~)/.test(l))) return lines;
  const stack: number[] = [];
  return lines.map((l) => {
    const m = MARKER.exec(l);
    if (!m) return l.trim();
    const w = indentWidth(m[1]!);
    while (stack.length && stack[stack.length - 1]! > w) stack.pop();
    if (!stack.length || stack[stack.length - 1]! < w) stack.push(w);
    return `${"  ".repeat(stack.length - 1)}${l.slice(m[1]!.length)}`;
  });
}

/** `> a`, a nested `> > b`, a lazy line, and the blank `>` the editor puts between a paragraph and a list or a nested quote. */
function canonQuote(lines: string[]): string[] {
  if (!lines.length || !/^ {0,3}>/.test(lines[0]!)) return lines;
  const parsed: { depth: number; text: string }[] = [];
  for (const l of lines) {
    const m = /^((?: {0,3}> ?)*)(.*)$/.exec(l)!;
    const prev = parsed[parsed.length - 1];
    let depth = (m[1]!.match(/>/g) ?? []).length;
    const plain = m[2]!.trim() && !MARKER.test(m[2]!) && !/^(?:#|>|```|~~~|\||[-*_]{3})/.test(m[2]!.trim());
    if (prev?.text.trim() && plain && depth < prev.depth) depth = prev.depth; // a line continuing the paragraph above belongs to the quote that paragraph is in
    if (!depth) depth = prev?.depth ?? 0;
    parsed.push({ depth, text: m[2]! });
  }
  const kept = parsed.filter((p, i) => {
    if (p.text.trim()) return true;
    const prev = parsed.slice(0, i).reverse().find((q) => q.text.trim());
    const next = parsed.slice(i + 1).find((q) => q.text.trim());
    return !(prev && next && (next.depth !== prev.depth || MARKER.test(next.text))); // only the blank line that merely separates a list or a nested quote
  });
  return kept.map((p) => `${"> ".repeat(p.depth)}${p.text}`.trimEnd());
}

const trim = (s: string) => s.replace(/^[ \t]+|[ \t]+$/g, ""); // other kinds of blanks are text
/** One table row as its cells (unescaped pipes split; the outer pipes are optional), or null when it has no pipe. */
function cells(line: string): string[] | null {
  const t = trim(line);
  if (!t.includes("|")) return null;
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && i + 1 < t.length) cur += t[i]! + t[++i]!;
    else if (t[i] === "|") (out.push(trim(cur)), (cur = ""));
    else cur += t[i]!;
  }
  out.push(trim(cur));
  if (t.startsWith("|")) out.shift();
  if (t.endsWith("|") && !t.endsWith("\\|")) out.pop();
  return out;
}
const DELIM = /^:?-+:?$/;
function canonTable(lines: string[]): string[] | null {
  if (lines.length < 2) return null;
  const head = cells(lines[0]!);
  const delim = cells(lines[1]!);
  if (!head || !delim || delim.length !== head.length || !delim.every((c) => DELIM.test(c))) return null;
  return lines.map((l, i) => {
    const c = cells(l);
    if (!c) return l;
    return `|${(i === 1 ? c.map((x) => (x.startsWith(":") ? ":" : "-") + "-" + (x.endsWith(":") ? ":" : "-")) : c).join("|")}|`;
  });
}

/** A block's text with the harmless differences smoothed out, so two spellings of the same thing compare equal. */
export function canon(src: string): string {
  // in a picture, `$` and `<!--` are written so that they stay part of it (lib/pictureText): the same words
  let s = mapPictures(trimLines(src.replace(/\r\n/g, "\n")), (m) => m.replace(/&#36;/g, "$").replace(/&lt;!--/g, "<!--").replace(/\\<!--/g, "<!--"));
  const table = canonTable(s.split("\n"));
  if (table) return table.join("\n");
  s = canonQuote(canonList(s.split("\n"))).join("\n");
  if (!/```|~~~|^(?: {4}|\t)/m.test(s)) s = joinBlanks(s.replace(/(?<=\S)[ \t]{2,}(?=\S)/g, " ")); // runs of blanks inside text read as one
  s = s
    .replace(/\\\[(\[[^[\]\n]+)\]\\\]\(/g, "[$1]]\\(") // `[[a]](b)` as text: once written `\[[a]\](b)`, which was no link
    .replace(/(<br\s*\/?>)[ \t]+/g, "$1") // the space after a break tag is not kept
    .replace(/\*\*_(?=\S)([^_\n]+?)_\*\*|\*__(?=\S)([^_\n]+?)__\*|_\*\*(?=\S)([^*\n]+?)\*\*_|__\*(?=\S)([^*\n]+?)\*__/g, (_m, a, b, c, d) => `***${a ?? b ?? c ?? d}***`) // bold and italic together
    .replace(/^([^\n]+)\n={2,}$/, "# $1") // setext headings
    .replace(/^([^\n]+)\n-{2,}$/, "## $1")
    .replace(/^(#{1,6})([ \t]+.*?)(?:[ \t]+#+)?$/gm, "$1$2") // closing hashes
    .replace(/^ {0,3}([-*_])(?:[ \t]*\1){2,}$/gm, "---") // rules
    .replace(/^([ \t]*)(?:`{3,}|~{3,})/gm, "$1```") // fence style and length
    .replace(/<((?:https?|ftp):\/\/[^\s<>]+|[\w.+-]+@[\w-]+(?:\.[\w-]+)+)>/g, "$1") // <address> is written as the bare address
    .replace(/^([ \t]*)[*+]([ \t])/gm, "$1-$2") // bullet character
    .replace(/(^|[^\w\\*])__(?=\S)([^_\n]+?)(?<=\S)__(?![\w*])/g, "$1**$2**") // strong with underscores
    .replace(/(^|[^\w\\*])_(?=\S)([^_\n]+?)(?<=\S)_(?![\w*])/g, "$1*$2*"); // emphasis with underscores
  return s;
}

function parts(e: Editor, text: string): { kind: string; from: number; to: number }[] {
  roundTrip(e, ""); // parsing runs the extensions' markdown-it setup
  const md = (e.storage as unknown as { markdown: MdStorage }).markdown.parser.md;
  const blocks: { kind: string; from: number; to: number }[] = [];
  for (const t of md.parse(text, {})) {
    if (t.level !== 0 || !t.map || t.nesting < 0) continue;
    const last = blocks[blocks.length - 1];
    if (last && last.from === t.map[0] && last.to === t.map[1]) continue; // a list the editor cut in two is one block of source
    blocks.push({ kind: t.type.replace(/_open$/, ""), from: t.map[0], to: t.map[1] });
  }
  return blocks;
}

const LIST_BLOCK = /^(bullet|ordered)_list$/;

/** A block the editor fails on is one it cannot hold: it stays as written, the rest of the note opens. */
const tried = <T,>(run: () => T, otherwise: T): T => {
  try {
    return run();
  } catch {
    return otherwise;
  }
};

/** Does this block come back from the editor as it is (or as an accepted, stable equivalent)? */
function holds(e: Editor, src: string, kind: string, prevKind: string): boolean {
  if (src.includes(RAW_PREFIX) || src.includes(END_LINE) || src.includes(START_LINE)) return false;
  if (kind === "code_block") return false; // indented code: kept as written
  // up to three spaces before a paragraph are layout (Markdown ignores them): the paragraph is held, not kept as written
  if (kind === "paragraph") src = src.replace(/^ {1,3}(?=\S)/gm, "");
  if ((kind === "bullet_list" || kind === "ordered_list") && prevKind === kind) return false; // two lists in a row would merge into one
  const out = roundTrip(e, src);
  if (out === src.replace(/\s+$/, "")) return true;
  if (canon(out) !== canon(src)) return false;
  return canon(roundTrip(e, out)) === canon(out); // an equivalent rewrite is fine once, and the same every time after
}

/**
 * The note's Markdown with every block the editor cannot hold exactly replaced by a raw-block line.
 * Text that holds as a whole (the usual case) is returned unchanged after one pass.
 */
export function guardMarkdown(text: string): string {
  const src = text.replace(/\r\n/g, "\n");
  if (!src.trim()) return text;
  const e = guardEditor();
  const exact = tried(() => roundTrip(e, src) === src.replace(/\s+$/, ""), false);
  const source = src.split("\n");
  const lines = [...source];
  const blocks = parts(e, src);
  let kept = false;
  const swaps: { from: number; to: number; raw: string }[] = [];
  let prev = "";
  if (!exact)
    for (const [i, b] of blocks.entries()) {
      const chunk = source.slice(b.from, b.to).join("\n").replace(/\s+$/, "");
      const asTags = keepTags(chunk); // underline or a colour written in another order than ours: its tags stay tags, the block stays text
      const held = !chunk.trim() || tried(() => holds(e, chunk, b.kind, prev), false);
      if (!held && asTags !== chunk && tried(() => canon(roundTrip(e, asTags)) === canon(chunk), false)) {
        lines.splice(b.from, b.to - b.from, ...keepTags(source.slice(b.from, b.to).join("\n")).split("\n"));
        kept = true;
      } else if (!held) {
        // a list right above it with no blank line between (`- a`, `+ b`) is kept with it: a blank line would come between them
        const above = blocks[i - 1];
        if (above?.to === b.from && LIST_BLOCK.test(above.kind) && LIST_BLOCK.test(b.kind) && lines[b.from - 1]!.trim() && swaps[swaps.length - 1]?.to !== above.to)
          swaps.push({ from: above.from, to: above.to, raw: source.slice(above.from, above.to).join("\n") });
        swaps.push({ from: b.from, to: b.to, raw: chunk });
      }
      prev = b.kind;
    }
  // a block the cursor cannot enter (raw Markdown, raw HTML) that ends the note gets an empty paragraph after it
  const end = blocks[blocks.length - 1];
  const needsEnd = !!end && (end.kind === "html_block" || swaps.some((s) => s.to === end.to));
  const start = blocks[0];
  const needsStart = !!start && (start.kind === "html_block" || swaps.some((s) => s.from === start.from));
  if (!swaps.length && !needsEnd && !needsStart) return kept ? lines.join("\n") : text;
  // blocks with no blank line between them (`- a`, `+ b`, `* c`) stay one raw block, so the gap between them is kept too
  const merged: typeof swaps = [];
  for (const s of swaps) {
    const prev = merged[merged.length - 1];
    if (prev && prev.to === s.from) Object.assign(prev, { to: s.to, raw: source.slice(prev.from, s.to).join("\n").replace(/\s+$/, "") });
    else merged.push({ ...s });
  }
  const out = [...lines];
  for (const s of [...merged].reverse()) out.splice(s.from, s.to - s.from, "", encodeRaw(s.raw), ""); // blank lines keep it a block of its own
  if (needsEnd) out.push("", END_LINE, ""); // the blank line first: HTML runs on to the next one, and would take the marker into the note
  if (needsStart) out.unshift(START_LINE, "");
  return out.join("\n");
}

