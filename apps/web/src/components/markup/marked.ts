/**
 * Pictures marked up in a note that is not saved yet. Loading the other window's text must not drop one without a word:
 * it takes the old one's place, or goes to the end.
 */
import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { setPicture } from "../editor/pictureView";

const held = new Map<string, Map<string, string>>(); // note -> new address -> the address it replaced

export function holdMarked(noteId: string, url: string, was: string): void {
  held.set(noteId, (held.get(noteId) ?? new Map<string, string>()).set(url, was));
}
export const forgetMarked = (noteId: string, url: string) => void held.get(noteId)?.delete(url);

/** After the stored text was loaded over `mine`. */
export function keepMarked(editor: Editor, noteId: string, mine: string, loaded: string): void {
  for (const [url, was] of held.get(noteId) ?? []) {
    forgetMarked(noteId, url);
    if (!mine.includes(url) || loaded.includes(url)) continue;
    let at = -1;
    editor.state.doc.descendants((n, p) => void (at < 0 && n.type.name === "image" && n.attrs.src === was && (at = p)));
    if (at >= 0) setPicture(editor, at, { src: url });
    else editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph", content: [{ type: "image", attrs: { src: url } }] });
    toast.warning("The marked-up picture was kept", { description: at >= 0 ? "It is in the loaded text, in the place of the old one." : "It is at the end of the loaded text.", duration: 12_000 });
  }
}
