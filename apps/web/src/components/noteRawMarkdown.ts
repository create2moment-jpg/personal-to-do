import { Extension, Node } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";

/**
 * A block of Markdown the editor cannot hold exactly (a table with more cells than its header, `- [-]` task
 * statuses, `\(maths\)`, footnote continuations, tab-indented outlines…). Rewriting it would change what other tools
 * read, so its source is kept as written in an atom node: shown (and editable) as source text, written back
 * byte for byte. `guardMarkdown` (lib/noteGuard) decides which blocks become raw blocks, when a note is opened.
 *
 * In the Markdown handed to the editor such a block is one line, `<!--ppos-raw:BASE64-->` (an HTML comment, so
 * markdown-it reads it as one block whatever the source holds, blank lines included).
 */

export const RAW_PREFIX = "<!--ppos-raw:";
/** Written after a raw block that ends a note: an empty paragraph, where typing at the end of the note goes. */
export const END_LINE = "<!--ppos-end-->";
const RAW_LINE = /^<!--ppos-raw:([A-Za-z0-9+/]*={0,2})-->$/;

export function encodeRaw(source: string): string {
  const bytes = new TextEncoder().encode(source);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return `${RAW_PREFIX}${btoa(bin)}-->`;
}

/** The source inside a raw-block line, or null when this is not one (an ordinary HTML comment). */
export function decodeRaw(line: string): string | null {
  const m = RAW_LINE.exec(line.trim());
  if (!m) return null;
  try {
    const bin = atob(m[1]!);
    return new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bin, (c) => c.charCodeAt(0)));
  } catch {
    return null;
  }
}

const attr = (s: string) => s.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "&#10;");

/** markdown-it html_block rule: a raw-block line becomes the placeholder the node below parses. */
export function rawBlockHtml(content: string): string | null {
  if (content.trim() === END_LINE) return "<p></p>"; // the empty paragraph after a raw block at the end of a note
  const source = decodeRaw(content);
  return source === null ? null : `<div data-raw-md="${attr(source)}"></div>`;
}

function view(raw: string, onInput: (v: string) => void) {
  const dom = document.createElement("div");
  dom.className = "raw-md";
  dom.contentEditable = "false";
  const label = document.createElement("span");
  label.className = "raw-md-label";
  label.textContent = "Markdown kept as written";
  const ta = document.createElement("textarea");
  ta.value = raw;
  ta.spellcheck = false;
  ta.setAttribute("aria-label", "Markdown source of this block");
  const fit = () => {
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  };
  ta.addEventListener("input", () => {
    fit();
    onInput(ta.value);
  });
  dom.append(label, ta);
  queueMicrotask(fit);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fit);
  return { dom, ta, fit };
}

export const RawMarkdownBlock = Node.create({
  name: "rawMarkdown",
  group: "block",
  atom: true,
  selectable: false, // typing while it is selected would replace the whole block: its text is edited in its own field
  draggable: false,
  addAttributes() {
    return { raw: { default: "", parseHTML: (el) => el.getAttribute("data-raw-md") ?? "", renderHTML: () => ({}) } };
  },
  parseHTML() {
    return [{ tag: "div[data-raw-md]", priority: 70 }];
  },
  renderHTML({ node }) {
    return ["div", { "data-raw-md": node.attrs.raw as string }];
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const v = view(node.attrs.raw as string, (value) => {
        const at = getPos();
        if (at === undefined) return;
        editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { raw: value }));
      });
      return {
        dom: v.dom,
        update: (next) => {
          if (next.type !== current.type) return false;
          current = next;
          if (v.ta.value !== next.attrs.raw) {
            v.ta.value = next.attrs.raw as string;
            v.fit();
          }
          return true;
        },
        stopEvent: () => true, // keys, clicks and pastes inside the source are the textarea's own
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
        parse: {},
      },
    };
  },
});

/**
 * A raw block (Markdown or HTML) cannot hold the cursor, so one at the very end of a note gets an empty paragraph after it:
 * that is where typing at the end of the note goes (an empty last paragraph is not written out).
 */
export const AfterRawBlock = Extension.create({
  name: "afterRawBlock",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey("afterRawBlock"),
        appendTransaction: (_trs, _old, state) => {
          const last = state.doc.lastChild;
          if (!last || (last.type.name !== RawMarkdownBlock.name && last.type.name !== "rawHtmlBlock")) return null;
          return state.tr.insert(state.doc.content.size, state.schema.nodes.paragraph!.create());
        },
      }),
    ];
  },
});
