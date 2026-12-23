/** A copy button on every code block of a note (also read-only and embedded). It lies beside the block, not in it, so it is
 *  never part of the text, the selection or what is saved. */
import { Extension } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { toast } from "sonner";
import { fillAction } from "./blanks/fillAction";

/** A further button in the same row, left of Copy. `run` gets the block's text as it is now, and the button to place things by. */
export interface CodeAction {
  id: string;
  label: string;
  visible: (code: string) => boolean;
  run: (code: string, anchor: HTMLButtonElement) => void;
}
export const CODE_ACTIONS: CodeAction[] = [fillAction];

function toolbar(actions: CodeAction[], view: EditorView, getPos: () => number | undefined): HTMLElement {
  const bar = document.createElement("div");
  bar.className = "code-copy";
  bar.contentEditable = "false";
  const add = (text: string, run: (code: string, anchor: HTMLButtonElement) => void) => {
    const el = document.createElement("button");
    el.type = "button";
    el.textContent = text;
    el.addEventListener("mousedown", (e) => e.preventDefault()); // the caret stays where it is
    el.addEventListener("click", (e) => {
      e.preventDefault();
      e.stopPropagation(); // an embedded note opens on a click
      const at = getPos();
      const node = at === undefined ? null : view.state.doc.nodeAt(at);
      if (node) run(node.textContent, el);
    });
    bar.appendChild(el);
    return el;
  };
  for (const a of actions) add(a.label, a.run);
  let back = 0;
  const copy = add("Copy", (code) => {
    // the block's text as it is: no line end is added
    Promise.resolve()
      .then(() => navigator.clipboard.writeText(code))
      .then(() => {
        copy.textContent = "Copied";
        window.clearTimeout(back);
        back = window.setTimeout(() => (copy.textContent = "Copy"), 1500);
      })
      .catch(() => toast("Copy blocked by the browser", { description: "Select the text and copy it manually." }));
  });
  copy.setAttribute("aria-label", "Copy code");
  return bar;
}

function build(doc: PMNode): DecorationSet {
  const out: Decoration[] = [];
  doc.descendants((node, pos) => {
    if (node.type.name === "codeBlock") {
      const actions = CODE_ACTIONS.filter((x) => x.visible(node.textContent));
      const key = ["code-copy", ...actions.map((x) => x.id)].join(" "); // the row is drawn again when what it offers changes
      out.push(Decoration.widget(pos, (view, getPos) => toolbar(actions, view, getPos), { key, side: -1, ignoreSelection: true, stopEvent: () => true }));
    }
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
