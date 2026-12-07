import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey, TextSelection } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import type KatexType from "katex";
import "../styles/note-math.css";
import { findMath, inlineText, MATH_LANG, serializeText, setupMathParsing, type MathRange } from "./mathScan";

// ---------------------------------------------------------------- KaTeX, loaded on first use (own chunk, CSS and fonts from the bundle)

let katex: typeof KatexType | null = null;
let katexLoading: Promise<typeof KatexType> | null = null;

function loadKatex(): Promise<typeof KatexType> {
  katexLoading ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([m]) => (katex = m.default));
  return katexLoading;
}

export function paintMath(el: HTMLElement, tex: string, display: boolean) {
  const run = (k: typeof KatexType) => {
    try {
      k.render(tex, el, { displayMode: display, throwOnError: false, trust: false, strict: "ignore" });
    } catch {
      el.textContent = tex;
    }
  };
  if (katex) run(katex);
  else {
    el.textContent = tex; // shown until KaTeX has loaded
    loadKatex().then(run, () => undefined);
  }
}

// ---------------------------------------------------------------- the editor extension

interface Found extends MathRange {
  /** Absolute document positions. */
  from: number;
  to: number;
  /** A whole `$$` code block (not maths inside a paragraph). */
  block?: boolean;
}

/** A `$$` block (a code block with the maths language) is shown with its rendering right below the source. */
function scan(doc: PMNode): Found[] {
  const out: Found[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock" && node.attrs.language === MATH_LANG) {
      if (node.textContent.trim()) out.push({ from: pos, to: pos + node.nodeSize, display: true, tex: node.textContent.trim(), block: true });
      return false;
    }
    if (!node.isTextblock || node.type.spec.code) return !node.isTextblock;
    const text = inlineText(node);
    if (text.includes("$")) for (const r of findMath(text)) out.push({ ...r, from: pos + 1 + r.from, to: pos + 1 + r.to });
    return false;
  });
  return out;
}

const mathKey = new PluginKey<Found[]>("maths");

/**
 * `$inline$` and `$$display$$` maths, rendered with KaTeX like Obsidian's live preview: the source is hidden until
 * the cursor enters it (always rendered when read-only). Source stays plain text, so it saves as written.
 */
export const Maths = Extension.create({
  name: "maths",

  addStorage() {
    return { markdown: { parse: { setup: setupMathParsing } } };
  },

  // Maths is stored unescaped (Obsidian reads it as is): swap in a text serialiser that knows about it.
  // tiptap-markdown reads each extension's own storage, so set it on the Text extension itself
  // (editor.storage.text is a separate object and changing it has no effect on saving).
  onBeforeCreate() {
    const text = this.editor.extensionManager.extensions.find((e) => e.name === "text");
    if (!text) return;
    const storage = (text.storage ?? {}) as { markdown?: Record<string, unknown> };
    storage.markdown = { ...storage.markdown, serialize: serializeText };
    text.storage = storage;
  },

  addProseMirrorPlugins() {
    const editor = this.editor;
    return [
      new Plugin<Found[]>({
        key: mathKey,
        state: {
          init: (_, state) => scan(state.doc),
          apply: (tr, old) => (tr.docChanged ? scan(tr.doc) : old),
        },
        props: {
          decorations(state) {
            const found = mathKey.getState(state) ?? [];
            if (!found.length) return DecorationSet.empty;
            const editable = editor.options.editable !== false;
            const { from, to } = state.selection;
            const decos: Decoration[] = [];
            for (const m of found) {
              if (m.block) {
                decos.push(Decoration.node(m.from, m.to, { class: "note-math-block" }));
                decos.push(Decoration.widget(m.to, () => mathDom(m.tex, true, "note-math-live"), { key: `blk|${m.tex}`, side: 1, ignoreSelection: true }));
                continue;
              }
              const delim = m.display ? 2 : 1;
              const srcLen = m.to - m.from;
              const active = editable && from <= m.to && to >= m.from;
              const id = `${m.display ? "d" : "i"}|${srcLen}|${m.tex}`;
              if (active) {
                decos.push(Decoration.inline(m.from, m.to, { class: "note-math-src" }));
                decos.push(Decoration.widget(m.to, () => mathDom(m.tex, m.display, "note-math-live"), { key: `live|${id}`, side: 1, ignoreSelection: true }));
              } else {
                decos.push(Decoration.inline(m.from, m.to, { class: "note-math-hidden" }));
                const toDOM = (view: EditorView, getPos: () => number | undefined) => {
                  const el = mathDom(m.tex, m.display, "note-math");
                  el.addEventListener("mousedown", (e) => {
                    if (!view.editable) return;
                    e.preventDefault();
                    const at = getPos();
                    if (at === undefined) return;
                    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, at - srcLen + delim)));
                    view.focus();
                  });
                  return el;
                };
                decos.push(Decoration.widget(m.to, toDOM, { key: `show|${id}`, side: -1 }));
              }
            }
            return DecorationSet.create(state.doc, decos);
          },
        },
      }),
    ];
  },
});

function mathDom(tex: string, display: boolean, cls: string): HTMLElement {
  const el = document.createElement(display ? "div" : "span");
  el.className = display ? `${cls} display` : cls;
  el.setAttribute("role", "math");
  el.setAttribute("aria-label", `Maths: ${tex}`);
  el.contentEditable = "false";
  paintMath(el, tex, display);
  return el;
}
