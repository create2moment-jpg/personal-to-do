import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { toast } from "sonner";
import { isList, type Unit } from "./blockModel";

/** Put deleted blocks back where they were, as far as that place still exists; they always come back somewhere. */
export function putBack(tr: Transaction, content: Fragment, pos: number, list: PMNode | null): Transaction {
  const $pos = tr.doc.resolve(Math.min(Math.max(pos, 0), tr.doc.content.size));
  if (list && isList($pos.parent) && $pos.parent.type === list.type) return tr.insert($pos.pos, content);
  const top = $pos.depth ? $pos.after(1) : $pos.pos;
  return tr.insert(top, list ? list.copy(content) : content);
}

/**
 * "Deleted … Undo" (called just before the block is deleted). Undo right away takes the deletion back; after more typing
 * it only puts the block back, so nothing typed since is lost. A kept-as-written block is deleted a moment later (the page keeps a version first),
 * so the message waits for that.
 */
export function offerUndo(editor: Editor, before: PMNode, unit: Unit, name: string) {
  const content = before.slice(unit.from, unit.to).content;
  const list = unit.kind === "item" ? before.resolve(unit.from).parent : null;
  let pos = unit.from;
  let after: PMNode | null = null;
  let id: string | number | undefined;
  const follow = ({ transaction }: { transaction: Transaction }) => {
    if (!transaction.docChanged) return;
    if (after) return void (pos = transaction.mapping.map(pos, -1));
    if (transaction.before !== before && !transaction.before.eq(before)) return stop();
    pos = transaction.mapping.map(unit.from, -1);
    after = editor.state.doc;
    id = toast(`${name} deleted`, { duration: 10_000, action: { label: "Undo", onClick: undo }, onDismiss: stop, onAutoClose: stop });
  };
  const stop = () => {
    clearTimeout(late);
    editor.off("transaction", follow);
    editor.off("destroy", gone);
  };
  const gone = () => {
    stop();
    if (id !== undefined) toast.dismiss(id);
  };
  const undo = () => {
    stop();
    if (editor.isDestroyed || !editor.isEditable) return void toast.error("The note is not open for editing any more", { description: "The deleted text is in the note’s History." });
    if (after && editor.state.doc.eq(after)) editor.commands.undo();
    else editor.view.dispatch(closeHistory(putBack(editor.state.tr, content, pos, list)).scrollIntoView());
    editor.view.focus();
  };
  const late = setTimeout(() => !after && stop(), 15_000);
  editor.on("transaction", follow);
  editor.on("destroy", gone);
}
