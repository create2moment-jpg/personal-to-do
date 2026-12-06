import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { api } from "./api";

/** The picture files in a paste or a drop (a screenshot is on the clipboard as a file). */
export const imageFiles = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])].filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));

/** Store each picture with the server (not inside the note: one screenshot can be bigger than a note may be) and put it in at the cursor. */
export async function insertImages(editor: Editor, files: File[], at?: number) {
  for (const f of files) {
    try {
      const { url } = await api.uploadNoteImage(f);
      const alt = f.name && f.name !== "image.png" ? f.name.replace(/\.[^.]+$/, "") : "";
      const content = { type: "image", attrs: { src: url, alt } };
      if (at !== undefined) editor.chain().focus().insertContentAt(at, content).run();
      else editor.chain().focus().insertContent(content).run();
      at = undefined;
    } catch (e) {
      toast.error(`Couldn’t add the picture: ${(e as Error).message}`);
    }
  }
}
