import { ArrowUpRight, StickyNote } from "lucide-react";
import type { BoardItem, CardRef } from "../../../lib/board";
import { useUi } from "../../../lib/ui-store";
import { ownKeys } from "./TurnInto";

/** A small link on an item to what was made from it: the note, or the task whose card it became. */
export function MadeLink({ item, refs, selected }: { item: BoardItem; refs: Record<string, CardRef>; selected: boolean }) {
  const ui = useUi();
  const noteId = typeof item.style.made_note === "string" ? item.style.made_note : null;
  const note = noteId ? refs[`note:${noteId}`] : undefined;
  const task = item.kind === "card" && item.ref_type === "task" && item.ref_id ? refs[`task:${item.ref_id}`] : undefined;
  const link = (label: string, open: () => void, kind: "note" | "task") => (
    <button
      type="button"
      className={`b-made ${kind}`}
      tabIndex={selected ? 0 : -1}
      aria-label={label}
      title={label}
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onKeyDown={ownKeys}
      onClick={open}
    >
      {kind === "note" ? <StickyNote size={11} /> : <ArrowUpRight size={12} />}
      {kind === "note" && <span>Note</span>}
    </button>
  );
  return (
    <>
      {task && !task.missing && link(`Open the task “${task.title}”`, () => ui.openTask(item.ref_id!), "task")}
      {note && !note.missing && link(`${item.style.from_note ? "Open the note this comes from" : "Open the note made from this"}: “${note.title}”`, () => ui.navigate("notes", noteId!), "note")}
    </>
  );
}
