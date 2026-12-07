import type { Editor } from "@tiptap/core";
import { findMath } from "./mathScan";
import { paintMath } from "./noteMath";
import { sanitizeHtml } from "./noteRawHtml";

/**
 * A rendered, read-only preview of a raw Markdown block: the note's own Markdown reader (tables, task lists, `==marks==`,
 * footnote marks, maths) turns the source into HTML, which is sanitised before it is shown. Nothing here is ever saved:
 * the block's source stays exactly as written.
 */

interface Token {
  content?: string;
}
interface MdRenderer {
  rules: Record<string, unknown>;
  render: (tokens: Token[], options: object, env: object) => string;
}
interface Md {
  parse: (src: string, env: object) => Token[];
  renderer: MdRenderer;
  options: object;
}

const CHECKBOX = /<input class="task-list-item-checkbox"[^>]*?(checked)?[^>]*>/g;

/** The sanitised HTML the Markdown source reads as. */
export function renderRawHtml(editor: Pick<Editor, "storage">, source: string): string {
  const md = (editor.storage as unknown as { markdown?: { parser?: { md: Md } } }).markdown?.parser?.md;
  if (!md) return sanitizeHtml(`<pre>${source.replace(/&/g, "&amp;").replace(/</g, "&lt;")}</pre>`);
  // the editor's own reader hides HTML behind placeholders; here the HTML is let through to be sanitised
  const renderer = Object.create(md.renderer) as MdRenderer;
  renderer.rules = { ...md.renderer.rules, html_block: (t: Token[], i: number) => t[i]!.content ?? "", html_inline: (t: Token[], i: number) => t[i]!.content ?? "" };
  let html = renderer.render(md.parse(source, {}), md.options, {});
  html = html
    .replace(CHECKBOX, (box) => (/checked/.test(box) ? "☑ " : "☐ "))
    .replace(/(?<!\\)\[\^([^\]\s]+)\](?!:)/g, "<sup>$1</sup>")
    .replace(/^<p>\[\^([^\]\s]+)\]:\s*/gm, "<p><sup>$1</sup> ");
  return sanitizeHtml(html);
}

/** Paint maths found in the text nodes of a rendered preview. */
function paintMaths(root: HTMLElement) {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const found: Text[] = [];
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    if ((n.nodeValue ?? "").includes("$") && !(n.parentElement?.closest("code, pre"))) found.push(n as Text);
  }
  for (const text of found) {
    const value = text.nodeValue ?? "";
    const ranges = findMath(value);
    if (!ranges.length) continue;
    const frag = document.createDocumentFragment();
    let at = 0;
    for (const r of ranges) {
      if (r.from > at) frag.append(value.slice(at, r.from));
      const el = document.createElement(r.display ? "div" : "span");
      el.className = "raw-md-math";
      paintMath(el, r.tex, r.display);
      frag.append(el);
      at = r.to;
    }
    if (at < value.length) frag.append(value.slice(at));
    text.replaceWith(frag);
  }
}

/** Fill `el` with the preview of `source`. */
export function paintRawPreview(editor: Pick<Editor, "storage">, el: HTMLElement, source: string) {
  if (!source.trim()) {
    el.replaceChildren();
    el.classList.add("empty");
    el.textContent = "(empty)";
    return;
  }
  el.classList.remove("empty");
  el.innerHTML = renderRawHtml(editor, source);
  el.querySelectorAll("a").forEach((a) => a.setAttribute("tabindex", "-1"));
  paintMaths(el);
  markHiddenCells(el, source);
}

// ---------------------------------------------------------------- why a block is kept as written, and what its preview hides

const DELIM = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const FENCE = /^\s*(```|~~~)/;
const splitCells = (line: string) => {
  const t = line.trim().replace(/^\|/, "").replace(/(?<!\\)\|$/, "");
  return t.split(/(?<!\\)\|/).map((c) => c.trim());
};

/** The pipe tables in a Markdown source: header cell count and the cells of every body row (outside code fences). */
export function sourceTables(source: string): { header: string[]; rows: string[][]; firstRow: number }[] {
  const lines = source.split("\n");
  const out: { header: string[]; rows: string[][]; firstRow: number }[] = [];
  let fenced = false;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    if (FENCE.test(l)) fenced = !fenced;
    if (fenced || !l.includes("|") || i + 1 >= lines.length || !lines[i + 1]!.includes("-") || !DELIM.test(lines[i + 1]!)) continue;
    const header = splitCells(l);
    const rows: string[][] = [];
    let j = i + 2;
    while (j < lines.length && lines[j]!.trim() && lines[j]!.includes("|")) rows.push(splitCells(lines[j++]!));
    out.push({ header, rows, firstRow: i + 2 });
    i = j - 1;
  }
  return out;
}

/** Table cells beyond the header are not drawn by the Markdown reader: show them, marked, so the preview is not missing text. */
function markHiddenCells(root: HTMLElement, source: string) {
  const tables = sourceTables(source);
  const drawn = [...root.querySelectorAll("table")];
  if (!tables.length || tables.length !== drawn.length) return;
  tables.forEach((t, i) => {
    const bodyRows = [...drawn[i]!.querySelectorAll("tbody tr")];
    t.rows.forEach((cells, r) => {
      const tr = bodyRows[r];
      if (!tr || cells.length <= t.header.length) return;
      cells.slice(t.header.length).forEach((text) => {
        const td = document.createElement("td");
        td.className = "raw-md-extra";
        td.textContent = text;
        td.title = `Beyond the ${t.header.length} columns of the header: kept in the source, not part of the table`;
        tr.append(td);
      });
    });
  });
}

/** Why the editor would not hold this block as it is, in one phrase (follows "kept exactly as written because"). */
export function rawReason(source: string): string {
  for (const t of sourceTables(source)) {
    const at = t.rows.findIndex((r) => r.length > t.header.length);
    if (at >= 0) return `row ${at + 1} of its table has ${t.rows[at]!.length} cells and the header has ${t.header.length}; the editor would drop the extra cell${t.rows[at]!.length - t.header.length > 1 ? "s" : ""}`;
  }
  if (/^\s*(?:[-*+]|\d+[.)])\s+\[[^\sxX]\]/m.test(source)) return "it uses task statuses such as [-] or [>], which a checkbox cannot hold";
  if (/\\\(|\\\[/.test(source)) return "it has maths written \\( … \\) or \\[ … \\], which the editor would turn into plain text";
  if (/^\[\^[^\]]+\]:/m.test(source)) return "it has footnotes whose text the editor would rewrite";
  if (/^\t+\S/m.test(source)) return "its lines are indented with tabs, which the editor writes as spaces";
  if (/<\/?[a-zA-Z][^>]*>|<!--/.test(source)) return "it holds HTML the editor cannot edit in place";
  return "the editor would write it in a different form";
}

const WORD = /[\p{L}\p{N}_]+/gu;
const countWords = (s: string) => {
  const m = new Map<string, number>();
  for (const w of s.toLowerCase().match(WORD) ?? []) m.set(w, (m.get(w) ?? 0) + 1);
  return m;
};
/** Words that are in the source and would not be in the converted text. */
export function lostWords(before: string, after: string): string[] {
  const a = countWords(after);
  const lost: string[] = [];
  for (const [w, n] of countWords(before)) if (n > (a.get(w) ?? 0)) lost.push(w);
  return lost;
}

const MATHS = /\\\([\s\S]*?\\\)|\\\[[\s\S]*?\\\]/;
/** What would be lost by converting `before` into `after` (empty when nothing). */
export function convertWarnings(before: string, after: string): string[] {
  const out: string[] = [];
  if (MATHS.test(before) && !MATHS.test(after)) out.push("Maths written \\( … \\) would become plain text.");
  const lost = lostWords(before, after);
  if (lost.length) out.push(`These words would disappear: ${lost.slice(0, 8).join(", ")}${lost.length > 8 ? ` and ${lost.length - 8} more` : ""}.`);
  return out;
}

// ---------------------------------------------------------------- what "Convert to rich text" would change

export interface DiffLine {
  kind: "same" | "del" | "add";
  text: string;
}

/** A line-by-line difference (longest common subsequence); very long texts are shown as removed then added. */
export function lineDiff(before: string, after: string): DiffLine[] {
  const a = before.split("\n");
  const b = after.split("\n");
  if (a.length * b.length > 4_000_000) return [...a.map((text) => ({ kind: "del" as const, text })), ...b.map((text) => ({ kind: "add" as const, text }))];
  const lcs: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--) lcs[i]![j] = a[i] === b[j] ? lcs[i + 1]![j + 1]! + 1 : Math.max(lcs[i + 1]![j]!, lcs[i]![j + 1]!);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: "same", text: a[i]! });
      i++;
      j++;
    } else if (lcs[i + 1]![j]! >= lcs[i]![j + 1]!) out.push({ kind: "del", text: a[i++]! });
    else out.push({ kind: "add", text: b[j++]! });
  }
  while (i < a.length) out.push({ kind: "del", text: a[i++]! });
  while (j < b.length) out.push({ kind: "add", text: b[j++]! });
  return out;
}
