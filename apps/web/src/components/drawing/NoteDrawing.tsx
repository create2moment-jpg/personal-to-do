/** "/" → Drawing in a note: a board is made, a link to it goes into the text and it opens here. */
import type { Editor } from "@tiptap/core";
import { TextSelection, type Transaction } from "@tiptap/pm/state";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { allSavers } from "../../lib/noteSaver";
import { openDrawing } from "./store";

export const NOTE_DRAWING_EVENT = "ppos:note-drawing";

/** A drawing opens over the note only when the note is stored: a rename made in it rewrites the
 *  link on the server, which has to hold the link, and must find no unsaved text here. */
export async function openFromNote(noteId: string, board: { board: string; title: string }): Promise<void> {
  const saver = allSavers().find((s) => s.noteId === noteId);
  if (saver && !(await saver.flush())) return void toast.error("The note isn’t saved yet", { description: `Open “${board.title}” again in a moment.` });
  openDrawing(board);
}

/** The keys of drawings asked for and not yet answered: asking again with one makes no second board. */
const asked = new Map<string, string>();

async function newDrawing(noteId: string) {
  const key = asked.get(noteId) ?? crypto.randomUUID();
  asked.set(noteId, key);
  for (let again = false; ; again = true) {
    try {
      const made = await api.newDrawing(noteId, key);
      asked.delete(noteId);
      return made;
    } catch (e) {
      const lost = !(e instanceof ApiError) || e.status >= 500; // it may have been made all the same
      if (!lost) asked.delete(noteId);
      if (!lost || again) throw e;
    }
  }
}

export function NoteDrawing({ editor, noteId }: { editor: Editor; noteId: string }) {
  const qc = useQueryClient();
  useEffect(() => {
    const dom = editor.view.dom;
    let busy = false;
    const make = async () => {
      if (busy) return;
      busy = true;
      // where it was asked for; typing or selecting meanwhile is left alone
      let at = editor.state.selection.to;
      const follow = ({ transaction }: { transaction: Transaction }) => void (at = transaction.mapping.map(at, -1));
      editor.on("transaction", follow);
      try {
        const made = await newDrawing(noteId);
        editor.off("transaction", follow);
        if (editor.isDestroyed) return void toast.warning("The drawing was made but the note was left", { description: `It is on the Boards screen: ${made.title}` });
        const { from, to, empty } = editor.state.selection;
        if (!empty && from < at && at < to) at = to;
        editor
          .chain()
          .insertContentAt(at, { type: "text", text: `[[board:${made.title}|${made.title}]]` }, { updateSelection: false })
          .command(({ tr }) => {
            if (!empty) tr.setSelection(TextSelection.create(tr.doc, tr.mapping.map(from, 1), tr.mapping.map(to, -1)));
            return true;
          })
          .run();
        editor.view.focus();
        await qc.invalidateQueries({ queryKey: ["boards"] });
        await openFromNote(noteId, { board: made.board_id, title: made.title });
      } catch (e) {
        toast.error("No drawing was made", { description: errorText(e) });
      } finally {
        editor.off("transaction", follow);
        busy = false;
      }
    };
    const on = () => void make();
    dom.addEventListener(NOTE_DRAWING_EVENT, on);
    return () => dom.removeEventListener(NOTE_DRAWING_EVENT, on);
  }, [editor, noteId, qc]);
  return null;
}
