/** A rename's link changes, made in the open editor as small edits: the caret, the scroll and Undo of what was typed stay. */
import type { Editor } from "@tiptap/core";
import { applyRenames, type Renames, samePlain, unescaped } from "../../lib/linkRename";

/** The new text of the note, or null (and nothing changed) when the editor does not show the links as plain text. */
export function followLinks(editor: Editor, renames: Renames, text: () => string): string | null {
  if (editor.isDestroyed) return null;
  const expected = applyRenames(text(), renames);
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const [was, now] of renames) {
      const [a, b] = [unescaped(was), unescaped(now)];
      for (let at = node.text!.indexOf(a); at >= 0; at = node.text!.indexOf(a, at + a.length)) tr.insertText(b, tr.mapping.map(pos + at), tr.mapping.map(pos + at + a.length));
    }
  });
  const send = (t: typeof tr) => editor.view.dispatch(t.setMeta("addToHistory", false).setMeta("preventUpdate", true));
  const before = editor.state.doc;
  send(tr);
  const now = text();
  if (samePlain(now, expected)) return now;
  send(editor.state.tr.replaceWith(0, editor.state.doc.content.size, before.content));
  return null;
}
