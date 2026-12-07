import { Extension, Node, type Editor } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { NodeSelection, Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import { lineDiff, paintRawPreview } from "./noteRawPreview";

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
/** The same at the start of a note that begins with a raw block: where typing at the start goes. */
export const START_LINE = "<!--ppos-start-->";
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
  if (content.trim() === END_LINE || content.trim() === START_LINE) return "<p></p>"; // the empty paragraph beside a raw block at the start or end of a note
  const source = decodeRaw(content);
  return source === null ? null : `<div data-raw-md="${attr(source)}"></div>`;
}

const RAW_TYPES = ["rawMarkdown", "rawHtmlBlock"];
const isRaw = (n: { type: { name: string } } | null | undefined) => !!n && RAW_TYPES.includes(n.type.name);

/**
 * A change to a raw block that cannot be undone from History alone (deleting it, converting it): the page that hosts
 * the editor first stores what is there and keeps it as a version, then calls `proceed`. With no host listening, it runs at once.
 */
export const RAW_CHANGE_EVENT = "ppos-raw-change";
export interface RawChangeDetail {
  reason: "before raw delete" | "before raw convert";
  proceed: () => void;
  handled: boolean;
}
export function beforeRawChange(dom: HTMLElement, reason: RawChangeDetail["reason"], proceed: () => void) {
  const detail: RawChangeDetail = { reason, proceed, handled: false };
  dom.dispatchEvent(new CustomEvent<RawChangeDetail>(RAW_CHANGE_EVENT, { bubbles: true, detail }));
  if (!detail.handled) proceed();
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, cls?: string, text?: string) {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text !== undefined) e.textContent = text;
  return e;
}

/** What "Convert to rich text" would write for this source, and the dialog that shows the difference. */
function askToConvert(before: string, after: string, onConvert: () => void) {
  const prior = document.activeElement as HTMLElement | null;
  const overlay = el("div", "raw-convert-overlay");
  const box = el("div", "raw-convert");
  box.setAttribute("role", "dialog");
  box.setAttribute("aria-modal", "true");
  box.setAttribute("aria-label", "Convert to rich text");
  const parts = lineDiff(before, after);
  const changed = parts.filter((p) => p.kind !== "same").length;
  box.append(el("h3", undefined, "Convert to rich text?"));
  box.append(
    el(
      "p",
      "faint",
      changed
        ? "The editor writes this block in its own way. Here is what would change; a version of the note is saved first, so you can go back from History."
        : "Nothing in the text changes: it only becomes editable in place. A version of the note is saved first.",
    ),
  );
  if (changed) {
    const pre = el("pre", "raw-convert-diff");
    pre.setAttribute("aria-label", "Changes");
    for (const p of parts) {
      const line = el("div", `diff-${p.kind}`, `${p.kind === "del" ? "− " : p.kind === "add" ? "+ " : "  "}${p.text}`);
      pre.append(line);
    }
    box.append(pre);
  }
  const row = el("div", "raw-convert-actions");
  const cancel = el("button", "btn", "Cancel");
  cancel.type = "button";
  const ok = el("button", "btn primary", "Convert");
  ok.type = "button";
  row.append(cancel, ok);
  box.append(row);
  overlay.append(box);
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    prior?.focus?.();
  };
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    }
  };
  document.addEventListener("keydown", onKey, true);
  cancel.addEventListener("click", close);
  ok.addEventListener("click", () => {
    close();
    onConvert();
  });
  overlay.addEventListener("mousedown", (e) => e.target === overlay && close());
  document.body.append(overlay);
  ok.focus();
}

function view(editor: Editor, raw: string, onInput: (v: string) => void, onConvert: () => void) {
  const dom = el("div", "raw-md");
  dom.contentEditable = "false";
  dom.setAttribute("data-raw-md", raw); // the node's own parse rule reads the source back from here when the browser reports a change
  const head = el("div", "raw-md-head");
  const label = el("span", "raw-md-label", "Kept exactly as written");
  const actions = el("span", "raw-md-actions");
  const edit = el("button", "raw-md-btn", "Edit source");
  edit.type = "button";
  edit.setAttribute("aria-pressed", "false");
  const convert = el("button", "raw-md-btn", "Convert to rich text");
  convert.type = "button";
  actions.append(edit, convert);
  head.append(label, actions);
  const preview = el("div", "raw-md-preview");
  preview.setAttribute("aria-label", "Preview of this block");
  const ta = el("textarea");
  ta.value = raw;
  ta.spellcheck = false;
  ta.hidden = true;
  ta.setAttribute("aria-label", "Markdown source of this block");
  const fit = () => {
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  };
  let editing = false;
  const show = (source: string) => {
    ta.hidden = !editing;
    preview.hidden = editing;
    edit.textContent = editing ? "Show preview" : "Edit source";
    edit.setAttribute("aria-pressed", String(editing));
    if (editing) {
      fit();
    } else paintRawPreview(editor, preview, source);
  };
  show(raw);
  edit.addEventListener("click", () => {
    editing = !editing;
    show(ta.value);
    if (editing) ta.focus();
  });
  convert.addEventListener("click", onConvert);
  ta.addEventListener("input", () => {
    fit();
    dom.setAttribute("data-raw-md", ta.value);
    onInput(ta.value);
  });
  dom.append(head, preview, ta);
  queueMicrotask(fit);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fit);
  return {
    dom,
    ta,
    fit,
    sync: (source: string) => {
      dom.setAttribute("data-raw-md", source);
      if (ta.value !== source) {
        ta.value = source;
        fit();
      }
      if (!editing) paintRawPreview(editor, preview, source);
    },
  };
}

/** Turn one raw block into ordinary nodes (after the page has stored a version and the person has seen the difference). */
function convertBlock(editor: Editor, node: { attrs: { raw: string } }, getPos: () => number | undefined) {
  const source = node.attrs.raw;
  const md = (editor.storage as unknown as { markdown: { parser: { parse: (s: string) => string }; serializer: { serialize: (d: unknown) => string } } }).markdown;
  const holder = document.createElement("div");
  holder.innerHTML = md.parser.parse(source);
  const doc = DOMParserFor(editor).parse(holder);
  const after = md.serializer.serialize(doc).replace(/\s+$/, "");
  askToConvert(source.replace(/\s+$/, ""), after, () =>
    beforeRawChange(editor.view.dom, "before raw convert", () => {
      const at = getPos();
      if (at === undefined || editor.state.doc.nodeAt(at)?.attrs.raw !== source) return; // changed meanwhile
      editor.chain().focus().insertContentAt({ from: at, to: at + 1 }, source).run();
    }),
  );
}
const DOMParserFor = (editor: Editor) => PMDOMParser.fromSchema(editor.schema);

export const RawMarkdownBlock = Node.create({
  name: "rawMarkdown",
  group: "block",
  atom: true,
  selectable: true, // Backspace / Delete next to it select it first (a second press deletes); typing while it is selected is ignored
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
  renderText({ node }) {
    return node.attrs.raw as string; // copied as plain text, the block's text goes with it
  },
  addNodeView() {
    return ({ node, editor, getPos }) => {
      let current = node;
      const v = view(
        editor,
        node.attrs.raw as string,
        (value) => {
          const at = getPos();
          if (at === undefined) return;
          editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { raw: value }));
        },
        () => convertBlock(editor, current as unknown as { attrs: { raw: string } }, getPos),
      );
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
        // keys, clicks and pastes inside the source field and its buttons are theirs; a click on the preview selects the block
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
        parse: {},
      },
    };
  },
});

/**
 * A raw block (Markdown or HTML) cannot hold the cursor, so one at the very start or end of a note gets an empty paragraph
 * beside it: that is where typing there goes (an empty paragraph next to a raw block at the edge is not written out).
 *
 * Backspace / Delete next to a raw block select it (visibly) instead of deleting it; a second press deletes it, after the
 * page has kept a version of the note (`beforeRawChange`). Typing while it is selected does nothing.
 */
export const AfterRawBlock = Extension.create({
  name: "afterRawBlock",
  priority: 1000,
  addProseMirrorPlugins() {
    const select = (view: EditorView, pos: number) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)).scrollIntoView());
      return true;
    };
    return [
      new Plugin({
        key: new PluginKey("afterRawBlock"),
        appendTransaction: (_trs, _old, state) => {
          const { doc } = state;
          const first = doc.firstChild;
          const last = doc.lastChild;
          let tr = state.tr;
          const p = state.schema.nodes.paragraph!;
          if (last && isRaw(last)) tr = tr.insert(tr.doc.content.size, p.create());
          if (first && isRaw(first)) tr = tr.insert(0, p.create());
          return tr.docChanged ? tr : null;
        },
        props: {
          handleKeyDown: (view, event) => {
            if (event.ctrlKey || event.metaKey || event.altKey) return false;
            const { selection: sel, doc } = view.state;
            if (event.key === "Backspace" || event.key === "Delete") {
              if (sel instanceof NodeSelection && isRaw(sel.node)) {
                const at = sel.from;
                const node = sel.node;
                event.preventDefault();
                beforeRawChange(view.dom, "before raw delete", () => {
                  const now = view.state.selection;
                  if (!(now instanceof NodeSelection) || now.from !== at || now.node !== node) return; // the person moved on while the version was saved
                  view.dispatch(view.state.tr.deleteSelection().scrollIntoView());
                });
                return true;
              }
              if (sel.empty && sel.$from.depth === 1) {
                const $from = sel.$from;
                const index = $from.index(0);
                if (event.key === "Backspace" && $from.parentOffset === 0 && index > 0 && isRaw(doc.child(index - 1))) {
                  event.preventDefault();
                  return select(view, $from.before() - doc.child(index - 1).nodeSize);
                }
                if (event.key === "Delete" && $from.parentOffset === $from.parent.content.size && index < doc.childCount - 1 && isRaw(doc.child(index + 1))) {
                  event.preventDefault();
                  return select(view, $from.after());
                }
              }
              return false;
            }
            if (sel instanceof NodeSelection && isRaw(sel.node)) {
              if (event.key === "Enter" || event.key === "Escape") {
                event.preventDefault();
                view.dispatch(view.state.tr.setSelection(TextSelection.near(doc.resolve(sel.to), 1)).scrollIntoView());
                return true;
              }
              if (event.key.length === 1) return true; // a letter would replace the whole block
            }
            return false;
          },
          handleTextInput: (view) => view.state.selection instanceof NodeSelection && isRaw(view.state.selection.node),
        },
      }),
    ];
  },
});
