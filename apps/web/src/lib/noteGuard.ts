import { Editor } from "@tiptap/core";
import { encodeRaw, END_LINE, RAW_PREFIX } from "../components/noteRawMarkdown";
import { noteExtensions } from "./noteMarkdown";

/**
 * Opening a note must never rewrite what other tools read. The editor holds most Markdown exactly, and a few
 * constructs in an equivalent form (setext headings become `#`, `~~~` fences become ```). Anything else it would change
 * (a table row with more cells than its header, `- [-]` task statuses, `\(maths\)`, `<br>`, footnote continuations,
 * tab-indented outlines, `1)` lists, bare URLs with brackets…) is found here, block by block, by actually opening that
 * block in a headless editor and saving it again. A block that does not come back the same (or in an accepted
 * equivalent form that is itself stable) is handed to the editor as a "raw block": its source, kept as written.
 */

type Tok = { type: string; level: number; map: [number, number] | null; nesting: number };
interface Parser {
  md: { parse: (src: string, env: object) => Tok[] };
}
interface MdStorage {
  getMarkdown: () => string;
  parser: Parser;
}

let headless: Editor | null = null;
function guardEditor(): Editor {
  headless ??= new Editor({ extensions: noteExtensions(), content: "" });
  return headless;
}
const roundTrip = (e: Editor, src: string) => {
  e.commands.setContent(src, false);
  return (e.storage as unknown as { markdown: MdStorage }).markdown.getMarkdown().replace(/\s+$/, "");
};

// ---- what counts as "the same": rewrites that change layout, not meaning

const trimLines = (s: string) => s.split("\n").map((l) => l.replace(/[ \t]+$/, "")).join("\n");

/** One table row as its cells (unescaped pipes split; the outer pipes are optional), or null when it has no pipe. */
function cells(line: string): string[] | null {
  const t = line.trim();
  if (!t.includes("|")) return null;
  const out: string[] = [];
  let cur = "";
  for (let i = 0; i < t.length; i++) {
    if (t[i] === "\\" && i + 1 < t.length) cur += t[i]! + t[++i]!;
    else if (t[i] === "|") (out.push(cur.trim()), (cur = ""));
    else cur += t[i]!;
  }
  out.push(cur.trim());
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
  let s = trimLines(src.replace(/\r\n/g, "\n"));
  const table = canonTable(s.split("\n"));
  if (table) return table.join("\n");
  s = s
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

/** Does this block come back from the editor as it is (or as an accepted, stable equivalent)? */
function holds(e: Editor, src: string, kind: string, prevKind: string): boolean {
  if (src.includes(RAW_PREFIX) || src.includes(END_LINE)) return false;
  if (kind === "code_block") return false; // indented code: kept as written
  if ((kind === "bullet_list" || kind === "ordered_list") && prevKind === kind) return false; // two lists in a row would merge into one
  const out = roundTrip(e, src);
  if (out === src.replace(/\s+$/, "")) return true;
  if (canon(out) !== canon(src)) return false;
  return roundTrip(e, out) === out; // an equivalent rewrite is fine once, and the same every time after
}

/**
 * The note's Markdown with every block the editor cannot hold exactly replaced by a raw-block line.
 * Text that holds as a whole (the usual case) is returned unchanged after one pass.
 */
export function guardMarkdown(text: string): string {
  const src = text.replace(/\r\n/g, "\n");
  if (!src.trim()) return text;
  const e = guardEditor();
  const exact = roundTrip(e, src) === src.replace(/\s+$/, "");
  const lines = src.split("\n");
  const blocks = parts(e, src);
  const swaps: { from: number; to: number; raw: string }[] = [];
  let prev = "";
  if (!exact)
    for (const b of blocks) {
      const chunk = lines.slice(b.from, b.to).join("\n").replace(/\s+$/, "");
      if (chunk.trim() && !holds(e, chunk, b.kind, prev)) swaps.push({ from: b.from, to: b.to, raw: chunk });
      prev = b.kind;
    }
  // a block the cursor cannot enter (raw Markdown, raw HTML) that ends the note gets an empty paragraph after it
  const end = blocks[blocks.length - 1];
  const needsEnd = !!end && (end.kind === "html_block" || swaps.some((s) => s.to === end.to));
  if (!swaps.length && !needsEnd) return text;
  // blocks with no blank line between them (`- a`, `+ b`, `* c`) stay one raw block, so the gap between them is kept too
  const merged: typeof swaps = [];
  for (const s of swaps) {
    const prev = merged[merged.length - 1];
    if (prev && prev.to === s.from) Object.assign(prev, { to: s.to, raw: lines.slice(prev.from, s.to).join("\n").replace(/\s+$/, "") });
    else merged.push({ ...s });
  }
  const out = [...lines];
  for (const s of [...merged].reverse()) out.splice(s.from, s.to - s.from, "", encodeRaw(s.raw), ""); // blank lines keep it a block of its own
  if (needsEnd) out.push(END_LINE, "");
  return out.join("\n");
}
