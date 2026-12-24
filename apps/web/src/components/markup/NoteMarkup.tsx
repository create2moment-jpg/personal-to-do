/** Marking up a picture of a note. The note then shows the new one (Undo in the text brings the old one back). */
import type { Editor } from "@tiptap/core";
import { api } from "../../lib/api";
import { markedPending, markedSettled } from "../../lib/markedAway";
import { allSavers } from "../../lib/noteSaver";
import { forgetMarked, holdMarked, noteMarked } from "./marked";
import { setPicture } from "../editor/pictureView";
import { MarkupDialog } from "./MarkupDialog";

export function NoteMarkup({ editor, noteId, src, pos, onClose }: { editor: Editor; noteId: string; src: string; pos: number; onClose: () => void }) {
  return (
    <MarkupDialog
      onClose={onClose}
      target={{
        where: "notes",
        name: src.slice(src.lastIndexOf("/") + 1),
        owner: noteId,
        save: async (picture, size) => {
          const { url } = await api.uploadNoteImage(picture, noteId);
          if (editor.isDestroyed) throw new Error("The note was left before the new picture was stored.");
          // typing elsewhere may have moved it
          let at = editor.state.doc.nodeAt(pos)?.attrs.src === src ? pos : -1;
          editor.state.doc.descendants((n, p) => void (at < 0 && n.type.name === "image" && n.attrs.src === src && (at = p)));
          if (at < 0) throw new Error("The picture is no longer in the note.");
          const width = editor.state.doc.nodeAt(at)!.attrs.width as number | null;
          const from = noteMarked(editor, noteId, url, src, at);
          setPicture(editor, at, { src: url, ...(width && { width: Math.max(40, Math.round((width * size.w) / size.was.w)) }) });
          // "Saved" only once the note holds it
          const saver = allSavers().find((s) => s.noteId === noteId);
          if (!saver) return;
          markedPending(noteId, url, from);
          if (await saver.flush()) return void markedSettled(noteId, url);
          holdMarked(noteId, url);
          saver.whenSaved(() => (forgetMarked(noteId, url), markedSettled(noteId, url)));
          return saver.state === "conflict"
            ? "The note changed somewhere else, so it is not saved. The new picture is in your text here: close this and choose in the note which text to keep."
            : `The note is not saved: ${saver.message || "try again in a moment"} The new picture is in your text here.`;
        },
      }}
    />
  );
}
