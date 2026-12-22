import type { Editor } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { Fragment, Node as PMNode } from "@tiptap/pm/model";
import type { Transaction } from "@tiptap/pm/state";
import { type Mappable, Mapping } from "@tiptap/pm/transform";
import { toast } from "sonner";
import { isList, type Unit } from "./blockModel";
import type { LostFold } from "./folding";

/** Put deleted blocks back where they were, as far as that place still exists; they always come back somewhere. */
export function putBack(tr: Transaction, content: Fragment, pos: number, list: PMNode | null): Transaction {
  const $pos = tr.doc.resolve(Math.min(Math.max(pos, 0), tr.doc.content.size));
  if (list && isList($pos.parent) && $pos.parent.type === list.type) return tr.insert($pos.pos, content);
  const top = $pos.depth ? $pos.after(1) : $pos.pos;
  return tr.insert(top, list ? list.copy(content) : content);
}

/** Put deleted hidden blocks back; `since` is what happened after they were deleted. */
export function putFoldBack(tr: Transaction, lost: LostFold, since: Mappable): Transaction {
  for (const p of [...lost.parts].reverse()) putBack(tr, p.content, since.map(p.pos, -1), null);
  return tr;
}

/** Undo one change in the middle of others: null when its place was changed again since. */
export function takeBack(tr: Transaction, before: PMNode, after: PMNode, since: Mappable): Transaction | null {
  const start = before.content.findDiffStart(after.content);
  const ends = before.content.findDiffEnd(after.content);
  if (start === null || !ends) return null;
  const overlap = Math.max(0, start - Math.min(ends.a, ends.b));
  const [a, b] = [ends.a + overlap, ends.b + overlap];
  const [from, to] = [since.map(start, 1), since.map(b, -1)];
  if (to < from || !tr.doc.slice(from, to).eq(after.slice(start, b))) return null;
  return tr.replace(from, to, before.slice(start, a));
}

/** Is deleted text in the note again (Ctrl+Z, a paste)? `after` is the note right after the deletion: the same text may be elsewhere too. */
export function isBack(now: PMNode, after: PMNode, nodes: readonly PMNode[]): boolean {
  const count = (doc: PMNode, n: PMNode) => {
    let found = 0;
    doc.descendants((c) => (c.eq(n) && found++, !c.isTextblock));
    return found;
  };
  const real = nodes.filter((n) => n.content.size || n.isAtom);
  return real.length > 0 && real.every((n) => count(now, n) > count(after, n));
}

/**
 * A message with Undo about what was just done. Undo right away is the ordinary Undo; after more typing only `back` is done,
 * so nothing typed since is lost.
 */
function offer(editor: Editor, text: string, back: (tr: Transaction, since: Mapping) => Transaction | null, done: (now: PMNode, after: PMNode) => boolean) {
  const after = editor.state.doc;
  const since = new Mapping();
  const follow = ({ transaction }: { transaction: Transaction }) => {
    if (!transaction.docChanged) return;
    since.appendMapping(transaction.mapping);
    if (transaction.getMeta("history$") && done(editor.state.doc, after)) gone(); // Ctrl+Z did it already
  };
  const stop = () => {
    editor.off("transaction", follow);
    editor.off("destroy", gone);
  };
  const gone = () => (stop(), void toast.dismiss(id));
  const undo = () => {
    stop();
    if (editor.isDestroyed || !editor.isEditable) return void toast.error("The note is not open for editing any more", { description: "The earlier text is in the note’s History." });
    if (done(editor.state.doc, after)) return;
    if (editor.state.doc.eq(after)) editor.commands.undo();
    else {
      const tr = back(editor.state.tr, since);
      if (!tr) return void toast("This part was changed since, so it was left alone", { description: "Ctrl+Z goes back step by step." });
      editor.view.dispatch(closeHistory(tr).scrollIntoView());
    }
    editor.view.focus();
  };
  const id = toast(text, { duration: 10_000, action: { label: "Undo", onClick: undo }, onDismiss: stop, onAutoClose: stop });
  editor.on("transaction", follow);
  editor.on("destroy", gone);
}

export const offerTakeBack = (editor: Editor, before: PMNode, text: string) => {
  const after = editor.state.doc;
  offer(editor, text, (tr, since) => takeBack(tr, before, after, since), (now) => now.eq(before));
};

/** Text that could not be seen was deleted (called while the editor is still drawing: the message waits for that). */
export const offerFold = (editor: Editor, lost: LostFold) => {
  queueMicrotask(() => !editor.isDestroyed && offer(editor, `${lost.count} hidden ${lost.count === 1 ? "block" : "blocks"} deleted`, (tr, since) => putFoldBack(tr, lost, since), (now, after) => isBack(now, after, lost.parts.flatMap((p) => [...p.content.content]))));
};

/**
 * "Deleted … Undo" for the block menu (called just before the block is deleted). A kept-as-written block is deleted a moment
 * later (the page keeps a version first), so the message waits for that.
 */
export function offerUndo(editor: Editor, before: PMNode, unit: Unit, name: string) {
  const content = before.slice(unit.from, unit.to).content;
  const list = unit.kind === "item" ? before.resolve(unit.from).parent : null;
  const stop = () => {
    clearTimeout(late);
    editor.off("transaction", follow);
  };
  const follow = ({ transaction }: { transaction: Transaction }) => {
    if (!transaction.docChanged) return;
    stop();
    if (transaction.before !== before && !transaction.before.eq(before)) return;
    const pos = transaction.mapping.map(unit.from, -1);
    offer(editor, `${name} deleted`, (tr, since) => putBack(tr, content, since.map(pos, -1), list), (now, after) => isBack(now, after, content.content));
  };
  const late = setTimeout(stop, 15_000);
  editor.on("transaction", follow);
}
