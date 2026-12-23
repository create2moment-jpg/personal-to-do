import { type Editor, Extension } from "@tiptap/core";
import { isHistoryTransaction } from "@tiptap/pm/history";
import type { Node as PMNode } from "@tiptap/pm/model";
import { type EditorState, Plugin, PluginKey, TextSelection, type Transaction } from "@tiptap/pm/state";
import { Decoration, DecorationSet, type EditorView } from "@tiptap/pm/view";
import { boxWanted, chipOf, TASK_HREF, TASK_LABEL } from "../../lib/taskLinks";
import type { TaskRef } from "../../lib/types";

/**
 * Lines tied to tasks, in the live editor only (B-120). The text stays the plain link `[task](#/task/<id>)`; here it is
 * drawn as a chip, and the box of its checklist line is drawn as the task is. The letter in the text is brought in line
 * only as part of a change the person makes anyway (it goes out with that save), never on its own.
 */

export interface Tie {
  id: string;
  /** Of the link's text. */
  from: number;
  to: number;
  /** The paragraph or heading it is in. */
  block: number;
  /** The checklist item whose box it stands for (the first tie of its first paragraph); else null. */
  item: number | null;
}

export function findTies(doc: PMNode): Tie[] {
  const out: Tie[] = [];
  const boxed = new Set<number>();
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return true;
    if (node.type.spec.code) return false;
    let run: { id: string; from: number; to: number; text: string } | null = null;
    const end = () => {
      if (run && run.text === TASK_LABEL) {
        const $at = doc.resolve(pos);
        const item = $at.parent.type.name === "taskItem" && $at.index() === 0 ? $at.before() : null;
        out.push({ id: run.id, from: run.from, to: run.to, block: pos, item: item !== null && !boxed.has(item) ? item : null });
        if (item !== null) boxed.add(item);
      }
      run = null;
    };
    node.forEach((child, offset) => {
      const link = child.isText && !child.marks.some((m) => m.type.name === "code") ? child.marks.find((m) => m.type.name === "link") : undefined;
      const id = link ? TASK_HREF.exec(String(link.attrs.href))?.[1] : undefined;
      if (!id || (run && run.id !== id)) end();
      if (!id) return;
      const from = pos + 1 + offset;
      run ??= { id, from, to: from, text: "" };
      run.to = from + child.nodeSize;
      run.text += child.text!;
    });
    end();
    return false;
  });
  return out;
}

export interface TaskTieStorage {
  /** The note is locked: its links are only text, nothing is asked about them or drawn from them. */
  off: boolean;
  refs: Map<string, TaskRef>;
  /** The ids the server has answered for (one that is not in `refs` is gone). */
  asked: Set<string>;
  /** When the note was last saved, for a deleted task. */
  saved: string | undefined;
  /** Ticked here after its task was deleted: the letter counts from then on. */
  released: Set<string>;
  open: ((taskId: string) => void) | null;
  toggle: ((ref: TaskRef, done: boolean) => void) | null;
  /** "Make a task" on the line the cursor is in (the / menu). */
  make: ((keep: boolean) => void) | null;
}

export const taskTieStorage = (editor: Editor) => (editor.storage as unknown as { taskTie?: TaskTieStorage }).taskTie;

const key = new PluginKey<{ ties: Tie[]; set: DecorationSet }>("taskTie");

/** The box of a tied item as it is to be shown; null: the letter in the text. */
const wanted = (st: TaskTieStorage, id: string) => (st.released.has(id) ? null : boxWanted(st.refs.get(id), st.saved));

function draw(doc: PMNode, st: TaskTieStorage) {
  const ties = st.off ? [] : findTies(doc);
  const decos: Decoration[] = [];
  for (const t of ties) {
    const ref = st.refs.get(t.id);
    const chip = chipOf(ref, st.asked.has(t.id));
    decos.push(
      Decoration.inline(t.from, t.to, {
        class: "tl-chip",
        "data-tl": chip.text,
        "data-state": chip.state,
        title: ref && !ref.deleted_at ? `Open the task “${ref.title}” (Alt+Enter)` : chip.state === "deleted" ? "This task was deleted" : "Task",
      }),
    );
    if (t.item === null) continue;
    const done = wanted(st, t.id);
    if (done !== null) decos.push(Decoration.node(t.item, t.item + doc.nodeAt(t.item)!.nodeSize, { class: "tl-tied", "data-tl-id": t.id, "data-tl-done": String(done) }));
  }
  return { ties, set: DecorationSet.create(doc, decos) };
}

/** Draw again: what is known about the tasks changed. */
export function redrawTies(editor: Editor) {
  if (!editor.isDestroyed) editor.view.dispatch(editor.state.tr.setMeta(key, true));
}

/** The boxes of tied lines that the text does not have right yet, set in `tr`. */
function syncLetters(state: EditorState, st: TaskTieStorage, tr: Transaction) {
  for (const t of key.getState(state)!.ties) {
    if (t.item === null) continue;
    const done = wanted(st, t.id);
    const item = state.doc.nodeAt(t.item)!;
    if (done !== null && item.attrs.checked !== done) tr.setNodeMarkup(t.item, undefined, { ...item.attrs, checked: done });
  }
}

/** The boxes on the screen: a tied one by its task, any other one by its own letter. */
function paintBoxes(view: EditorView) {
  view.dom.querySelectorAll<HTMLLIElement>("li[data-checked]").forEach((li) => {
    const box = li.querySelector<HTMLInputElement>(":scope > label > input");
    if (box) box.checked = (li.dataset.tlDone ?? li.dataset.checked) === "true";
  });
}

/** Takes the link away, with the space before it. */
export function cutTie(tr: Transaction, tie: { from: number; to: number }): Transaction {
  const space = tr.doc.textBetween(Math.max(0, tie.from - 1), tie.from) === " ";
  return tr.delete(space ? tie.from - 1 : tie.from, tie.to);
}

export const TaskTie = Extension.create<Record<string, never>, TaskTieStorage>({
  name: "taskTie",
  priority: 1000, // its keys come before those of lists
  addStorage() {
    return { off: false, refs: new Map(), asked: new Set(), saved: undefined, released: new Set(), open: null, toggle: null, make: null };
  },
  addKeyboardShortcuts() {
    const storage = this.storage;
    const at = (match: (t: Tie, pos: number) => boolean) => {
      const { selection } = this.editor.state;
      return selection.empty ? key.getState(this.editor.state)!.ties.find((t) => match(t, selection.from)) : undefined;
    };
    const cut = (tie: Tie | undefined) => {
      if (!tie) return false;
      this.editor.view.dispatch(cutTie(this.editor.state.tr, tie).scrollIntoView());
      return true;
    };
    return {
      Backspace: () => cut(at((t, pos) => pos > t.from && pos <= t.to)),
      Delete: () => cut(at((t, pos) => pos >= t.from && pos < t.to)),
      "Alt-Enter": () => {
        const { $from } = this.editor.state.selection;
        const tie = key.getState(this.editor.state)!.ties.find((t) => t.block === $from.before());
        const ref = tie && storage.refs.get(tie.id);
        if (!ref || ref.deleted_at || !storage.open) return !!tie;
        storage.open(ref.task_id);
        return true;
      },
    };
  },
  addProseMirrorPlugins() {
    const st = this.storage;
    return [
      new Plugin({
        key,
        state: {
          init: (_, state) => draw(state.doc, st),
          apply: (tr, old) => (tr.docChanged || tr.getMeta(key) ? draw(tr.doc, st) : old),
        },
        appendTransaction(transactions, _old, state) {
          const tr = state.tr;
          // only along with a change the person made: not for what was loaded, not for Undo (that would end Redo)
          const typed = transactions.some((t) => t.docChanged) && !transactions.some((t) => t.getMeta("preventUpdate") || isHistoryTransaction(t) || t.getMeta("addToHistory") === false);
          if (typed) syncLetters(state, st, tr);
          const { selection } = tr;
          if (!st.off && selection instanceof TextSelection && selection.empty && transactions.some((t) => t.selectionSet)) {
            // the cursor does not stop inside the chip
            const inside = findTies(tr.doc).find((t) => selection.from > t.from && selection.from < t.to);
            if (inside) tr.setSelection(TextSelection.create(tr.doc, inside.to));
          }
          return tr.docChanged || tr.selectionSet ? tr : null;
        },
        props: {
          decorations: (state) => key.getState(state)!.set,
          handleClick: (view, pos, event) => {
            const chip = (event.target as HTMLElement).closest?.(".tl-chip");
            if (!chip || event.altKey) return false;
            const tie = key.getState(view.state)!.ties.find((t) => pos >= t.from && pos <= t.to);
            const ref = tie && st.refs.get(tie.id);
            if (!ref || ref.deleted_at || !st.open) return false;
            st.open(ref.task_id);
            return true;
          },
        },
        view: (view) => {
          // a click on the box of a tied line is about the task, not about the letter
          const change = (e: Event) => {
            const box = e.target as HTMLInputElement;
            const li = box.type === "checkbox" ? box.closest<HTMLLIElement>("li[data-tl-id]") : null;
            if (!li || !view.editable) return;
            const ref = st.refs.get(li.dataset.tlId!);
            if (!ref) return;
            e.stopPropagation(); // before the list item hears it
            const done = box.checked;
            if (ref.deleted_at) {
              // an ordinary box again: the letter is written, from the state that was on the screen
              st.released.add(ref.id);
              const tie = key.getState(view.state)!.ties.find((t) => t.item !== null && view.nodeDOM(t.item) === li);
              if (tie) view.dispatch(view.state.tr.setNodeMarkup(tie.item!, undefined, { ...view.state.doc.nodeAt(tie.item!)!.attrs, checked: done }).setMeta(key, true));
              return;
            }
            box.checked = !done;
            st.toggle?.(ref, done);
          };
          view.dom.addEventListener("change", change, true);
          paintBoxes(view);
          return {
            update: () => paintBoxes(view),
            destroy: () => view.dom.removeEventListener("change", change, true),
          };
        },
      }),
    ];
  },
});
