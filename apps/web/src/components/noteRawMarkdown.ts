import { Extension, Node, type Editor } from "@tiptap/core";
import { DOMParser as PMDOMParser } from "@tiptap/pm/model";
import { type EditorState, NodeSelection, Plugin, PluginKey, Selection, TextSelection, type Transaction } from "@tiptap/pm/state";
import type { Node as PMNode } from "@tiptap/pm/model";
import type { EditorView } from "@tiptap/pm/view";
import { guardMarkdown } from "../lib/noteGuard"; // a cycle that is only used when a block is converted, long after both modules loaded
import { convertWarnings, lineDiff, paintRawPreview, rawReason } from "./noteRawPreview";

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

/** Set on a transaction that removes a raw block on purpose, once the page has kept a version of the note as it was. */
const RAW_CONFIRMED = "ppos-raw-confirmed";
/** Asks a raw block's view to show its source field (Enter, or a double-click on the preview). */
export const RAW_EDIT_EVENT = "ppos-raw-edit";

const counted = new WeakMap<PMNode, { total: number; nested: number }>();
/** How many raw blocks a document holds, and how many of them sit inside another block (a quote, a list). */
function countRaw(doc: PMNode) {
  let c = counted.get(doc);
  if (!c) {
    const found = { total: 0, nested: 0 };
    doc.descendants((n, _pos, parent) => {
      if (isRaw(n)) {
        found.total++;
        if (parent && parent.type.name !== "doc") found.nested++;
        return false;
      }
      return !n.isAtom;
    });
    counted.set(doc, (c = found));
  }
  return c;
}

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
  const staysRaw = guardMarkdown(after).includes(RAW_PREFIX); // the editor would keep it as a raw block again: converting does nothing
  const warnings = staysRaw ? [] : convertWarnings(before, after);
  box.append(el("h3", undefined, "Convert to rich text?"));
  if (staysRaw) {
    const w = el("p", "raw-convert-warn", "This block can’t be held by the editor: converted, it would come back as a kept-as-written block, so nothing would change. Edit its source instead.");
    w.setAttribute("role", "alert");
    box.append(w);
  } else {
    box.append(
      el(
        "p",
        "faint",
        changed
          ? "The editor writes this block in its own way. Here is what would change; a version of the note is saved first, so you can go back from History."
          : "Nothing in the text changes: it only becomes editable in place. A version of the note is saved first.",
      ),
    );
  }
  if (warnings.length) {
    const w = el("div", "raw-convert-warn");
    w.setAttribute("role", "alert");
    w.append(el("strong", undefined, "Text would be lost. "), ...warnings.map((x) => el("span", undefined, `${x} `)));
    box.append(w);
  }
  if (changed && !staysRaw) {
    const pre = el("pre", "raw-convert-diff");
    pre.setAttribute("aria-label", "Changes");
    for (const p of parts) {
      const line = el("div", `diff-${p.kind}`, `${p.kind === "del" ? "− " : p.kind === "add" ? "+ " : "  "}${p.text}`);
      pre.append(line);
    }
    box.append(pre);
  }
  const row = el("div", "raw-convert-actions");
  const cancel = el("button", "btn", staysRaw ? "Close" : "Cancel");
  cancel.type = "button";
  const ok = el("button", "btn primary", warnings.length ? "Convert anyway" : "Convert");
  ok.type = "button";
  row.append(cancel);
  if (!staysRaw) row.append(ok);
  box.append(row);
  overlay.append(box);
  const close = () => {
    overlay.remove();
    document.removeEventListener("keydown", onKey, true);
    document.removeEventListener("focusin", onFocus, true);
    prior?.focus?.();
  };
  const focusables = () => [...box.querySelectorAll<HTMLElement>("button, [href], input, textarea, select, [tabindex]:not([tabindex='-1'])")].filter((n) => !n.hasAttribute("disabled"));
  const onKey = (e: KeyboardEvent) => {
    if (e.key === "Escape") {
      e.stopPropagation();
      close();
    } else if (e.key === "Tab") {
      // keep Tab inside the dialog: the page behind it is not reachable until it is closed
      const items = focusables();
      if (!items.length) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const at = document.activeElement;
      if (!box.contains(at)) {
        e.preventDefault();
        first.focus();
      } else if (e.shiftKey && at === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && at === last) {
        e.preventDefault();
        first.focus();
      }
    }
  };
  const onFocus = (e: FocusEvent) => {
    if (!(e.target instanceof HTMLElement) || !box.contains(e.target)) focusables()[0]?.focus();
  };
  document.addEventListener("keydown", onKey, true);
  document.addEventListener("focusin", onFocus, true);
  cancel.addEventListener("click", close);
  ok.addEventListener("click", () => {
    close();
    onConvert();
  });
  overlay.addEventListener("mousedown", (e) => e.target === overlay && close());
  document.body.append(overlay);
  (staysRaw ? cancel : warnings.length ? cancel : ok).focus(); // with text at stake, the safe button has the focus
}

export interface RawViewOptions {
  editor: Editor;
  raw: string;
  /** The attribute that carries the source in the block's DOM (the node's parse rule reads it back when the browser reports a change). */
  attrName: string;
  cls: string;
  paint: (preview: HTMLElement, source: string) => void;
  reason: (source: string) => string;
  onInput: (v: string) => void;
  onConvert: () => void;
  /** Esc in the source field: back to the editor with this block selected (so Enter starts a new line after it). */
  onLeave: () => void;
}

/** The shared look of a kept-as-written block: a header, a preview, a source field, and the keys that work while it is selected. */
export function rawView(o: RawViewOptions) {
  const { raw, attrName, paint } = o;
  const dom = el("div", o.cls);
  dom.contentEditable = "false";
  dom.setAttribute(attrName, raw);
  dom.setAttribute("role", "group");
  dom.setAttribute("aria-label", "Block kept exactly as written");
  const head = el("div", "raw-md-head");
  const label = el("span", "raw-md-label", "Kept exactly as written");
  const actions = el("span", "raw-md-actions");
  const hint = el("span", "raw-md-hint", "Enter: new line · F2 or double-click: edit source · Esc: leave the source · Backspace: delete");
  const edit = el("button", "raw-md-btn", "Edit source");
  edit.type = "button";
  edit.setAttribute("aria-pressed", "false");
  const convert = el("button", "raw-md-btn", "Convert to rich text");
  convert.type = "button";
  actions.append(edit, convert);
  head.append(label, hint, actions);
  const why = el("div", "raw-md-why");
  const preview = el("div", "raw-md-preview");
  preview.setAttribute("aria-label", "Preview of this block");
  preview.title = "Double-click to edit the source";
  const ta = el("textarea");
  ta.value = raw;
  ta.spellcheck = false;
  ta.hidden = true;
  ta.setAttribute("aria-label", "Source of this block");
  const fit = () => {
    ta.style.height = "auto";
    ta.style.height = `${ta.scrollHeight}px`;
  };
  let editing = false;
  const paintWhy = (source: string) => {
    why.textContent = `Kept exactly as written because ${o.reason(source)}.`;
  };
  const show = (source: string) => {
    ta.hidden = !editing;
    preview.hidden = editing;
    edit.textContent = editing ? "Show preview" : "Edit source";
    edit.setAttribute("aria-pressed", String(editing));
    paintWhy(source);
    if (editing) {
      fit();
    } else paint(preview, source);
  };
  show(raw);
  const toggle = (on: boolean) => {
    if (editing === on) return;
    editing = on;
    show(ta.value);
    if (editing) ta.focus();
  };
  // a mouse click on the header buttons does not move the keyboard focus onto them (a Space typed next would press the button
  // again); closing the source puts the cursor back in the editor with this block selected, like Esc does
  edit.addEventListener("mousedown", (e) => e.preventDefault());
  edit.addEventListener("click", () => {
    const closing = editing;
    toggle(!editing);
    if (closing) o.onLeave();
  });
  preview.addEventListener("dblclick", (e) => {
    e.preventDefault();
    toggle(true);
  });
  dom.addEventListener(RAW_EDIT_EVENT, () => toggle(true));
  convert.addEventListener("click", o.onConvert);
  ta.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || e.isComposing) return;
    e.preventDefault();
    e.stopPropagation();
    toggle(false); // the source field is closed (what was typed is already in the note) and the editor has the focus again
    o.onLeave();
  });
  ta.addEventListener("input", () => {
    fit();
    dom.setAttribute(attrName, ta.value);
    paintWhy(ta.value);
    o.onInput(ta.value);
  });
  dom.append(head, why, preview, ta);
  queueMicrotask(fit);
  if (typeof requestAnimationFrame === "function") requestAnimationFrame(fit);
  return {
    dom,
    ta,
    fit,
    sync: (source: string) => {
      if (editing && ta.value !== source && document.activeElement === ta) {
        // The cursor is in this source field: it is the person's open editor and a remote change never overwrites it. What is
        // typed here goes back into the note (the save is then refused as a conflict if the note moved on, never overwritten).
        queueMicrotask(() => ta.value !== source && o.onInput(ta.value));
        return;
      }
      dom.setAttribute(attrName, source);
      if (ta.value !== source) {
        ta.value = source;
        fit();
      }
      paintWhy(source);
      if (!editing) paint(preview, source);
    },
  };
}

/** Turn one raw block into ordinary nodes (after the page has stored a version and the person has seen the difference). */
export function convertRaw(editor: Editor, source: string, getPos: () => number | undefined, toHtml: (source: string) => string, current: () => string) {
  const md = (editor.storage as unknown as { markdown: { serializer: { serialize: (d: unknown) => string } } }).markdown;
  const holder = document.createElement("div");
  holder.innerHTML = toHtml(source);
  const doc = DOMParserFor(editor).parse(holder);
  const after = md.serializer.serialize(doc).replace(/\s+$/, "");
  askToConvert(source.replace(/\s+$/, ""), after, () =>
    beforeRawChange(editor.view.dom, "before raw convert", () => {
      const at = getPos();
      if (at === undefined || current() !== source) return; // changed meanwhile
      const { state } = editor.view;
      editor.view.dispatch(state.tr.replaceWith(at, at + 1, doc.content).setMeta(RAW_CONFIRMED, true).scrollIntoView());
      editor.view.focus();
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
      const v = rawView({
        editor,
        raw: node.attrs.raw as string,
        attrName: "data-raw-md",
        cls: "raw-md",
        paint: (preview, source) => paintRawPreview(editor, preview, source),
        reason: rawReason,
        onInput: (value) => {
          const at = getPos();
          if (at === undefined) return;
          editor.view.dispatch(editor.state.tr.setNodeMarkup(at, undefined, { raw: value }));
        },
        onConvert: () => {
          const md = (editor.storage as unknown as { markdown: { parser: { parse: (s: string) => string } } }).markdown;
          convertRaw(editor, current.attrs.raw as string, getPos, (src) => md.parser.parse(src), () => current.attrs.raw as string);
        },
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

/** Put the cursor back in the editor with this raw block selected (Enter then starts a line after it, Backspace deletes it). */
export function selectBlock(editor: Editor, getPos: () => number | undefined) {
  const at = getPos();
  editor.view.focus();
  if (at === undefined) return;
  editor.view.dispatch(editor.state.tr.setSelection(NodeSelection.create(editor.state.doc, at)).scrollIntoView());
}

/** After a raw block: the start of the next line, or a new empty line when the next block is not a paragraph (another raw block, a table, a list). */
function moveAfter(view: EditorView, always = false): boolean {
  const { state } = view;
  const to = state.selection.to;
  const next = state.doc.resolve(to).nodeAfter;
  let tr = state.tr;
  if (always || !next || !next.isTextblock) tr = tr.insert(to, state.schema.nodes.paragraph!.create());
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, to + 1)).scrollIntoView());
  return true;
}

/**
 * With a raw block selected: a line to type on, right after it. An empty paragraph that is already there is used (the
 * end of a note), otherwise a new one is made. `text` (what was typed) goes into it, so typing over a selected block is
 * never lost and never replaces the block.
 */
function lineAfter(view: EditorView, text = ""): boolean {
  const { state } = view;
  const to = state.selection.to;
  const next = state.doc.resolve(to).nodeAfter;
  const para = state.schema.nodes.paragraph!;
  let tr = state.tr;
  let at = to + 1;
  if (next && next.type === para && next.content.size === 0) {
    if (text) tr = tr.insertText(text, to + 1);
  } else {
    tr = tr.insert(to, para.create(null, text ? state.schema.text(text) : undefined));
  }
  at += text.length;
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, at)).scrollIntoView());
  return true;
}

/**
 * A raw block (Markdown or HTML) cannot hold the cursor, so one at the very start or end of a note gets an empty paragraph
 * beside it: that is where typing there goes (an empty paragraph next to a raw block at the edge is not written out).
 *
 * Backspace / Delete next to a raw block select it (visibly) instead of deleting it; a second press deletes it, after the
 * page has kept a version of the note (`beforeRawChange`). Typing while it is selected starts a new line after it (the block
 * is never replaced and the text is never dropped); Enter does the same without text; F2 (or a double-click, or its "Edit
 * source" button) opens the source; Escape moves on to a line after it, and in the source field leaves it; a paste goes after it.
 *
 * Whatever else would remove a raw block (cut, ⌘Enter, a selection across it, a typed replacement) is held back
 * until the page has kept a version of the note, then done. Nothing wraps a raw block in a quote or a list.
 */
export const AfterRawBlock = Extension.create({
  name: "afterRawBlock",
  priority: 1000,
  addProseMirrorPlugins() {
    const select = (view: EditorView, pos: number) => {
      view.dispatch(view.state.tr.setSelection(NodeSelection.create(view.state.doc, pos)).scrollIntoView());
      return true;
    };
    let current: EditorView | null = null;
    return [
      new Plugin({
        key: new PluginKey("afterRawBlock"),
        view: (v) => {
          current = v;
          return {
            destroy: () => {
              if (current === v) current = null;
            },
          };
        },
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
        filterTransaction: (tr: Transaction, state: EditorState) => {
          if (!tr.docChanged || tr.getMeta(RAW_CONFIRMED) || tr.getMeta("preventUpdate") !== undefined || tr.getMeta("history$") !== undefined) return true; // loading a note, undo and redo, or already confirmed
          const before = countRaw(state.doc);
          const after = countRaw(tr.doc);
          if (after.nested > before.nested) return false; // a quote or list command would wrap the block: it is left as it is
          if (after.total >= before.total) return true;
          const view = current;
          if (!view) return true;
          // a raw block would go: keep a version of the note first, then do exactly this (if nothing else changed meanwhile)
          const steps = tr.steps.slice();
          const base = state.doc;
          const selection = tr.selection.toJSON();
          const ui = tr.getMeta("uiEvent");
          const scroll = tr.scrolledIntoView;
          void Promise.resolve().then(() =>
            beforeRawChange(view.dom, "before raw delete", () => {
              if (view.isDestroyed || !view.state.doc.eq(base)) return; // the person moved on while the version was saved
              const next = view.state.tr;
              for (const step of steps) if (next.maybeStep(step).failed) return;
              try {
                next.setSelection(Selection.fromJSON(next.doc, selection));
              } catch {
                /* the selection after the change is wherever the steps left it */
              }
              next.setMeta(RAW_CONFIRMED, true);
              if (ui !== undefined) next.setMeta("uiEvent", ui);
              if (scroll) next.scrollIntoView();
              view.dispatch(next);
            }),
          );
          return false;
        },
        props: {
          handleKeyDown: (view, event) => {
            const { selection: sel, doc } = view.state;
            const rawSelected = sel instanceof NodeSelection && isRaw(sel.node);
            if (rawSelected && !event.isComposing) {
              if (event.key === "Enter") {
                event.preventDefault();
                return lineAfter(view); // a new line, as in any editor; the source opens with F2, a double-click or its button
              }
              if (event.key === "F2") {
                event.preventDefault();
                const dom = view.nodeDOM(sel.from) as HTMLElement | null;
                dom?.dispatchEvent(new CustomEvent(RAW_EDIT_EVENT));
                return true;
              }
              if (event.key === "Escape") {
                event.preventDefault();
                return moveAfter(view);
              }
            }
            if ((event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && (event.key === "End" || event.key === "Home") && !event.isComposing) {
              // the end (start) of the note is a line to type on, never a raw block the browser would select
              const edge = event.key === "End" ? TextSelection.near(doc.resolve(doc.content.size), -1) : TextSelection.near(doc.resolve(0), 1);
              if (edge instanceof TextSelection) {
                event.preventDefault();
                view.dispatch(view.state.tr.setSelection(edge).scrollIntoView());
                return true;
              }
            }
            if (event.ctrlKey || event.metaKey || event.altKey) return false;
            if (event.key === "Backspace" || event.key === "Delete") {
              if (sel instanceof NodeSelection && isRaw(sel.node)) {
                const at = sel.from;
                const node = sel.node;
                event.preventDefault();
                beforeRawChange(view.dom, "before raw delete", () => {
                  const now = view.state.selection;
                  if (!(now instanceof NodeSelection) || now.from !== at || now.node !== node) return; // the person moved on while the version was saved
                  view.dispatch(view.state.tr.deleteSelection().setMeta(RAW_CONFIRMED, true).scrollIntoView());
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
            if (rawSelected && event.key.length === 1 && !event.isComposing) {
              // a letter would replace the whole block: it starts a new line after it instead
              event.preventDefault();
              return lineAfter(view, event.key);
            }
            return false;
          },
          handleTextInput: (view, _from, _to, text) => {
            if (!(view.state.selection instanceof NodeSelection && isRaw(view.state.selection.node))) return false;
            return lineAfter(view, text); // composed or pasted-as-typed text: same as a typed letter
          },
          // pasting with a block selected would replace it: the paste goes to a new line after it
          handlePaste: (view) => {
            const sel = view.state.selection;
            if (!(sel instanceof NodeSelection) || !isRaw(sel.node)) return false;
            moveAfter(view, true);
            return false;
          },
        },
      }),
    ];
  },
});
