/** A copy button on every code block of a note (also read-only and embedded). It lies beside the block, not in it, so it is
 *  never part of the text, the selection or what is saved. */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { toast } from "sonner";

function button(view: EditorView, getPos: () => number | undefined): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "code-copy";
  bar.contentEditable = "false";
  const b = document.createElement("button");
  b.type = "button";
  b.textContent = "Copy";
  b.setAttribute("aria-label", "Copy code");
  let back = 0;
  b.addEventListener("mousedown", (e) => e.preventDefault()); // the caret stays where it is
  b.addEventListener("click", (e) => {
    e.preventDefault();
    e.stopPropagation(); // an embedded note opens on a click
    const at = getPos();
    const node = at === undefined ? null : view.state.doc.nodeAt(at);
    if (!node) return;
    // the block's text as it is: no line end is added
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(node.textContent))
      .then(() => {
        b.textContent = "Copied";
        window.clearTimeout(back);
        back = window.setTimeout(() => (b.textContent = "Copy"), 1500);
      })
      .catch(() => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }));
  });
  bar.appendChild(b);
  return bar;
}

function build(doc: PMNode): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") out.push(Decoration.widget(pos, button, { key: "code-copy", side: -1, ignoreSelection: true, stopEvent: () => true }));
    return !node.isTextblock;
  });
  return DecorationSet.create(doc, out);
}

const key = new PluginKey<DecorationSet>("codeCopy");

export const CodeCopy = Extension.create({
  name: "codeCopy",
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: { init: (_c, { doc }) => build(doc), apply: (tr, old) => (tr.docChanged ? build(tr.doc) : old) },
        props: { decorations: (state) => key.getState(state) },
      }),
    ];
  },
});
