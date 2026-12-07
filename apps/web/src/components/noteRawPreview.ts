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
