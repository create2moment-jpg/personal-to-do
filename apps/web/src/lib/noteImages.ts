import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { api } from "./api";

/** The picture files in a paste or a drop (a screenshot is on the clipboard as a file). */
export const imageFiles = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])].filter((f) => /^image\/(png|jpe?g|gif|webp)$/.test(f.type));

/** Picture files that cannot be added (SVG can hold scripts; HEIC and others are not read by every browser): said out loud instead of doing nothing. */
export const unsupportedImages = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])].filter((f) => /^image\//.test(f.type) && !/^image\/(png|jpe?g|gif|webp)$/.test(f.type));
export function explainUnsupported(files: File[]) {
  const svg = files.some((f) => f.type === "image/svg+xml");
  toast.warning(svg ? "SVG pictures can’t be pasted into a note" : "That picture type can’t be added to a note", {
    description: svg ? "An SVG can carry scripts, so it is not stored. Export it as a PNG or JPEG and add that." : "Use a PNG, JPEG, GIF or WebP picture.",
  });
}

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
      const status = (e as { status?: number } | null)?.status;
      toast.error(status === undefined ? "Couldn’t add the picture: Personal OS can’t be reached right now. Try again when it is back." : `Couldn’t add the picture: ${(e as Error).message}`);
    }
  }
}
