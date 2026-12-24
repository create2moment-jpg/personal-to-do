import type { Editor } from "@tiptap/core";
import type { Node as PMNode } from "@tiptap/pm/model";
import { closeHistory } from "@tiptap/pm/history";
import type { EditorState, Transaction } from "@tiptap/pm/state";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { invalidateTasks } from "../../lib/queries";
import { TASK_LABEL, taskHref } from "../../lib/taskLinks";
import { serializerOf, turnInto, type Unit } from "./blockModel";
import { readable } from "./selectionText";
import { withoutMarks } from "./lineMarks";
import { cutTie, findTies } from "./taskTie";
import { tryUndo } from "../../lib/tryUndo";

/** "Make a task" on a line of a note (B-120): the task is made, and on a checklist line it is tied to that line. */

export interface Line {
  /** The paragraph. */
  block: number;
  node: PMNode;
  /** A checklist line is tied; a plain line or list line only when it is to become one. */
  kind: "check" | "plain";
  /** The words, without the chip. */
  text: string;
  tie: string | null;
}

/** The line the position is in; null where a line cannot carry a task (a heading, a table, code, a quote). */
export function lineAt(state: EditorState, pos: number): Line | null {
  const $pos = state.doc.resolve(pos);
  const node = $pos.parent;
  if (node.type.name !== "paragraph" || $pos.depth < 1) return null;
  const parent = $pos.node($pos.depth - 1);
  const first = $pos.index($pos.depth - 1) === 0;
  const kind = parent.type.name === "taskItem" && first ? "check" : (parent.type.name === "listItem" && first) || parent.type.name === "doc" ? "plain" : null;
  if (!kind) return null;
  const block = $pos.before();
  const ties = findTies(state.doc).filter((t) => t.block === block);
  const tr = state.tr;
  for (const t of [...ties].reverse()) cutTie(tr, t);
  const now = tr.doc.nodeAt(block)!;
  const text = withoutMarks(readable(now.textBetween(0, now.content.size, " ", " ")).replace(/\s+/g, " ").trim());
  return { block, node, kind, text, tie: ties[0]?.id ?? null };
}

/** The line stands under the page's "Agreed" heading. */
function underAgreed(state: EditorState, pos: number): boolean {
  let heading = "";
  state.doc.nodesBetween(0, pos, (node) => {
    if (node.type.name !== "heading") return true;
    heading = node.textContent.trim().toLowerCase();
    return false;
  });
  return heading === "agreed";
}

/** The list item or paragraph of the line, as `turnInto` takes it; null for an item of a sub-list. */
function unitOf(state: EditorState, block: number): Unit | null {
  const $at = state.doc.resolve(block);
  if ($at.depth === 0) return { kind: "block", from: block, to: block + state.doc.nodeAt(block)!.nodeSize };
  if ($at.depth !== 2) return null;
  return { kind: "item", from: $at.before(), to: $at.after() };
}

/** The transaction that turns a plain line into a checklist line (nothing to do on a checklist line); null: it cannot. */
export function asCheckLine(editor: Editor, line: Line): { tr: Transaction; block: number } | null {
  const { state } = editor;
  if (line.kind === "check") return { tr: state.tr, block: line.block };
  const unit = unitOf(state, line.block);
  const tr = unit && turnInto(state, unit, "todo", serializerOf(editor));
  if (!tr) return null;
  let block: number | null = null;
  tr.doc.descendants((n, pos, parent) => {
    if (parent?.type.name === "taskItem" && n.content.eq(line.node.content) && (block === null || Math.abs(pos - line.block) < Math.abs(block - line.block))) block = pos;
    return !n.isTextblock;
  });
  return block === null ? null : { tr, block };
}

/** `[task](#/task/<id>)` at the end of the first line of the paragraph. */
export function addTie(tr: Transaction, block: number, id: string): Transaction {
  const node = tr.doc.nodeAt(block)!;
  let end = node.content.size;
  node.forEach((child, offset) => {
    if (child.type.name === "hardBreak" && offset < end) end = offset;
  });
  const at = block + 1 + end;
  const link = tr.doc.type.schema.marks.link!.create({ href: taskHref(id) });
  const space = end > 0 && !/\s$/.test(tr.doc.textBetween(block + 1, at, " ", " "));
  tr.insert(at, tr.doc.type.schema.text(TASK_LABEL, [link]));
  if (space) tr.insert(at, tr.doc.type.schema.text(" "));
  return tr;
}

const short = (s: string) => (s.length > 60 ? `${s.slice(0, 59)}…` : s);

export interface MakeAsk {
  note: { title: string; locked?: boolean; dialogue_page?: boolean };
  /** A position in the line the task is for; null: the text is not from one line. */
  at: number | null;
  /** A plain line becomes a checklist line and gets the tie. */
  keep?: boolean;
  /** What the task is called (the selected text); without it the whole line. */
  task?: { title: string; description: string } | null;
  open: (taskId: string) => void;
}

export async function makeTask(editor: Editor, { note, at, keep, task, open }: MakeAsk): Promise<void> {
  if (note.locked) return void toast.error("A locked note can’t make tasks", { description: "The task would hold its text unencrypted." });
  const line = at === null ? null : lineAt(editor.state, at);
  if (line?.tie && (line.kind === "check" || keep)) return void toast("This line already has a task", { action: { label: "Open", onClick: () => open(line.tie!) } });
  // of the page of a review or dialogue only an agreed line, and nothing of the page but its words
  if (note.dialogue_page && !(line && underAgreed(editor.state, at!))) return void toast("Only a line under “Agreed” becomes a task here", { description: "The rest of this page is about the conversation. Copy by hand what you want elsewhere." });
  const about = !line || note.dialogue_page ? "" : `From the note [[${note.title}]]`;
  const whole = line && line.text.length > 200 ? line.text : "";
  const own = line?.text ? { title: whole ? `${line.text.slice(0, 199).trimEnd()}…` : line.text, description: [whole, about].filter(Boolean).join("\n\n") } : null;
  const what = note.dialogue_page ? own : (task ?? own);
  if (!what) return void toast("Write the line first", { description: "A task is made from the words of a line." });
  const tie = !!line && (line.kind === "check" || !!keep);
  if (tie && !asCheckLine(editor, line)) return void toast.error("This line can’t become a checklist line", { description: "Nothing was changed." });

  // the person may go on typing while the task is made: the line is followed through what they do
  let block: number | null = line?.block ?? null;
  const follow = ({ transaction }: { transaction: Transaction }) => {
    if (block === null) return;
    const moved = transaction.mapping.mapResult(block, 1);
    block = moved.deleted ? null : moved.pos;
  };
  editor.on("transaction", follow);
  let made;
  try {
    made = await api.createTask(what);
  } catch (e) {
    return void toast.error("The task was not made", { description: (e as Error).message });
  } finally {
    editor.off("transaction", follow);
  }
  invalidateTasks();

  let after: PMNode | null = null;
  if (tie && !editor.isDestroyed && editor.isEditable && block !== null) {
    const now = lineAt(editor.state, block + 1);
    // split, joined or rewritten meanwhile: the task was made for other words than are there now
    const ready = now && !now.tie && now.text === line!.text ? asCheckLine(editor, now) : null;
    if (ready) {
      editor.view.dispatch(closeHistory(addTie(ready.tr, ready.block, made.id))); // an Undo step of its own
      after = editor.state.doc;
      editor.view.dispatch(closeHistory(editor.state.tr));
    }
  }
  const undo = async () => {
    // the line first, while the editor is sure to be there; the task goes to the trash
    if (after && !editor.isDestroyed && editor.isEditable) {
      if (editor.state.doc.eq(after)) editor.commands.undo();
      else {
        const tr = editor.state.tr;
        for (const t of findTies(editor.state.doc).filter((t) => t.id === made.id).reverse()) cutTie(tr, t);
        editor.view.dispatch(tr);
      }
    }
    await api.deleteTask(made.id);
    invalidateTasks();
  };
  toast.success(`Task made: ${short(made.title)}`, {
    description: after ? "It is tied to this line." : tie ? "The line changed meanwhile, so the note was not changed." : "It is in the backlog. The note was not changed.",
    action: { label: "Undo", onClick: () => tryUndo(() => undo()) },
    cancel: { label: "Open", onClick: () => open(made.id) },
  });
}
