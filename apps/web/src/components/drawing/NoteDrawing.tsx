/** "/" → Drawing in a note: a board is made, a link to it goes into the text and it opens here. */
import type { Editor } from "@tiptap/core";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { openDrawing } from "./store";

export const NOTE_DRAWING_EVENT = "ppos:note-drawing";

/** The board was renamed while it was open: the links to it in this note follow. */
export function followRename(editor: Editor, was: string, now: string): void {
  if (was === now || editor.isDestroyed || /[[\]|#]/.test(now)) return;
  const links = [`[[board:${was}|${was}]]`, `[[board:${was}]]`];
  const tr = editor.state.tr;
  editor.state.doc.descendants((node, pos) => {
    if (!node.isText) return;
    for (const link of links)
      for (let at = node.text!.indexOf(link); at >= 0; at = node.text!.indexOf(link, at + link.length)) {
        const from = tr.mapping.map(pos + at);
        tr.insertText(link.split(was).join(now), from, from + link.length);
      }
  });
  if (tr.docChanged) editor.view.dispatch(tr);
}

export function NoteDrawing({ editor, noteId }: { editor: Editor; noteId: string }) {
  const qc = useQueryClient();
  useEffect(() => {
    const dom = editor.view.dom;
    let busy = false;
    const make = async () => {
      if (busy) return;
      busy = true;
      try {
        const made = await api.newDrawing(noteId);
        if (editor.isDestroyed) return void toast.warning("The drawing was made but the note was left", { description: `It is on the Boards screen: ${made.title}` });
        editor.chain().focus().insertContent({ type: "text", text: `[[board:${made.title}|${made.title}]]` }).run();
        await qc.invalidateQueries({ queryKey: ["boards"] });
        openDrawing({ board: made.board_id, title: made.title, onClose: (title) => followRename(editor, made.title, title) });
      } catch (e) {
        toast.error("No drawing was made", { description: errorText(e) });
      } finally {
        busy = false;
      }
    };
    const on = () => void make();
    dom.addEventListener(NOTE_DRAWING_EVENT, on);
    return () => dom.removeEventListener(NOTE_DRAWING_EVENT, on);
  }, [editor, noteId, qc]);
  return null;
}
