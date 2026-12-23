import { Node } from "@tiptap/core";
import DOMPurify from "dompurify";
import { keptTag } from "../lib/noteFormats";
import { convertRaw, rawBlockHtml, rawView, selectBlock } from "./noteRawMarkdown";

/**
 * Raw HTML inside Markdown (`<u>x</u>`, `<details>`, `<!-- comments -->`, `<img>` with sizes…) is kept verbatim.
 * The editor cannot edit it, so each piece is an atom node holding the exact source, written back unchanged;
 * it is shown sanitised (never executed) so an imported note cannot run anything.
 */

const FORBID_TAGS = ["style", "script", "iframe", "object", "embed", "link", "meta", "base", "form", "input", "button", "textarea", "select", "svg", "math"];

let hooked = false;
/** Sanitised HTML for display: no scripts, styles, forms, frames, event handlers or javascript: links. */
export function sanitizeHtml(html: string): string {
  if (!hooked) {
    hooked = true;
    DOMPurify.addHook("afterSanitizeAttributes", (node) => {
      if (node.tagName === "A") {
        node.setAttribute("target", "_blank");
        node.setAttribute("rel", "noopener noreferrer");
      }
    });
  }
  return DOMPurify.sanitize(html, { FORBID_TAGS, FORBID_ATTR: ["style", "srcdoc", "formaction"], ALLOW_DATA_ATTR: false });
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "&#10;");
interface MarkdownIt {
  renderer: { rules: Record<string, (tokens: { content?: string }[], idx: number) => string> };
}
const TASK_BOX = /^<input class="task-list-item-checkbox"/;
const BR = /^<br\s*\/?>$/i;

const patched = new WeakSet<object>();
/** markdown-it: turn HTML tokens into placeholders the nodes below pick up (instead of letting the DOM eat unknown tags). */
export function setupRawHtml(md: MarkdownIt): void {
  if (patched.has(md)) return;
  patched.add(md);
  md.renderer.rules.html_block = (tokens, idx) => rawBlockHtml(tokens[idx]!.content ?? "") ?? `<div data-raw-html="${attr((tokens[idx]!.content ?? "").replace(/\n+$/, ""))}"></div>`;
  md.renderer.rules.html_inline = (tokens, idx) => {
    const raw = tokens[idx]!.content ?? "";
    if (TASK_BOX.test(raw)) return raw; // the checkbox of a `- [ ]` item: tiptap-markdown reads it back
    return BR.test(raw) ? `<br data-hb="html:${attr(raw)}">` : `<span data-raw-html-inline="${attr(keptTag(raw))}"></span>`;
  };
}

/** Fill `dom` with the sanitised HTML of `raw`, or with its source when it shows nothing (a comment). */
function paintHtml(dom: HTMLElement, raw: string) {
  const safe = sanitizeHtml(raw);
  dom.classList.remove("raw-html-source");
  if (safe.trim() && !/^\s*<!--/.test(raw)) {
    dom.innerHTML = safe;
  } else {
    dom.classList.add("raw-html-source");
    dom.textContent = raw.length > 400 ? `${raw.slice(0, 397)}…` : raw;
  }
}

/** A block of HTML (`<details>…`, `<div>…`, comments). */
export const RawHtmlBlock = Node.create({
  name: "rawHtmlBlock",
  group: "block",
  atom: true,
  selectable: true,
  addAttributes() {
    return { raw: { default: "", parseHTML: (el) => el.getAttribute("data-raw-html") ?? "", renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: "div[data-raw-html]", priority: 60 }];
  },
  renderHTML({ node }) {
    return ["div", { "data-raw-html": node.attrs.raw as string }];
  },
  renderText({ node }) {
    return node.attrs.raw as string;
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const v = rawView({
        editor,
        raw: node.attrs.raw as string,
        attrName: "data-raw-html",
        cls: "raw-md raw-html-block",
        paint: (el, source) => paintHtml(el, source),
        reason: () => "it holds HTML, which the editor shows but cannot edit in place",
        onInput: (value) => {
          const at = getPos();
          if (at === undefined) return;
          editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { raw: value }));
        },
        onConvert: () => convertRaw(editor, current.attrs.raw as string, getPos, (src) => sanitizeHtml(src), () => current.attrs.raw as string),
        onLeave: () => selectBlock(editor, getPos),
      });
      return {
        dom: v.dom,
        update: (next) => {
          if (next.type !== current.type) return false;
          current = next;
          v.sync(next.attrs.raw as string);
          return true;
        },
        selectNode: () => v.dom.classList.add("ProseMirror-selectednode"),
        deselectNode: () => v.dom.classList.remove("ProseMirror-selectednode"),
        stopEvent: (event) => !!(event.target as HTMLElement | null)?.closest?.("textarea, button"),
        ignoreMutation: () => true,
      };
    };
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: { text: (s: string, escape?: boolean) => void; closeBlock: (n: unknown) => void }, node: { attrs: { raw: string } }) {
          state.text(node.attrs.raw, false);
          state.closeBlock(node);
        },
        parse: { setup: setupRawHtml },
      },
    };
  },
});

/** An inline HTML tag or fragment (`<u>`, `</u>`, `<kbd>`, `<span …>`). */
export const RawHtmlInline = Node.create({
  name: "rawHtmlInline",
  group: "inline",
  inline: true,
  atom: true,
  selectable: true,
  addAttributes() {
    return { raw: { default: "", parseHTML: (el) => el.getAttribute("data-raw-html-inline") ?? "", renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: "span[data-raw-html-inline]", priority: 60 }];
  },
  renderHTML({ node }) {
    return ["span", { "data-raw-html-inline": node.attrs.raw as string }];
  },
  renderText({ node }) {
    return node.attrs.raw as string;
  },
  addNodeView() {
    return ({ node }) => {
      const dom = document.createElement("span");
      dom.className = "raw-html-inline";
      dom.contentEditable = "false";
      dom.title = "HTML kept as written";
      dom.textContent = node.attrs.raw as string; // a tag on its own is shown as source: it only means something together with its partner
      return { dom };
    };
  },
  addStorage() {
    return {
      markdown: {
        serialize(state: { text: (s: string, escape?: boolean) => void }, node: { attrs: { raw: string } }) {
          state.text(node.attrs.raw, false);
        },
        parse: { setup: setupRawHtml },
      },
    };
  },
});
