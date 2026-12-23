import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { api } from "./api";

export const PICTURE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
const KEPT = /^image\/(png|jpe?g|gif|webp)$/;

/** The picture files in a paste or a drop (a screenshot is on the clipboard as a file). */
export const imageFiles = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])].filter((f) => KEPT.test(f.type));

/** Picture files that cannot be added (SVG can hold scripts; HEIC and others are not read by every browser): said out loud instead of doing nothing. */
export const unsupportedImages = (dt: DataTransfer | null | undefined): File[] => [...(dt?.files ?? [])].filter((f) => /^image\//.test(f.type) && !KEPT.test(f.type));
export function explainUnsupported(files: File[]) {
  const svg = files.some((f) => f.type === "image/svg+xml");
  toast.warning(svg ? "SVG pictures can’t be pasted into a note" : "That picture type can’t be added to a note", {
    description: svg ? "An SVG can carry scripts, so it is not stored. Export it as a PNG or JPEG and add that." : "Use a PNG, JPEG, GIF or WebP picture.",
  });
}

/** The caption a picture starts with: the file's name, unless it is the clipboard's "image.png". */
export const captionFor = (f: File) => (f.name && f.name !== "image.png" ? f.name.replace(/\.[^.]+$/, "").replace(/[[\]|\n]/g, " ") : "");

/** The pictures on the clipboard, asked for by a button or a menu; null when the browser does not let the page look. */
export async function clipboardPictures(): Promise<File[] | null> {
  try {
    const out: File[] = [];
    for (const item of await navigator.clipboard.read()) {
      const type = item.types.find((t) => KEPT.test(t));
      if (type) out.push(new File([await item.getType(type)], "image.png", { type }));
    }
    return out;
  } catch {
    return null;
  }
}

/** Ask for picture files; never resolves when the dialog is closed without one. */
export function pickPictures(multiple = true): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = PICTURE_TYPES;
    input.multiple = multiple;
    input.hidden = true;
    input.setAttribute("aria-label", "Picture from a file");
    input.onchange = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.oncancel = () => input.remove();
    document.body.appendChild(input);
    input.click();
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
