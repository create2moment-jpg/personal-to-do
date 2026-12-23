import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { addPictures } from "../components/editor/pictureUploads";

export const PICTURE_TYPES = "image/png,image/jpeg,image/gif,image/webp";
const KEPT = /^image\/(png|jpe?g|gif|webp)$/;

export const isPicture = (f: File) => KEPT.test(f.type);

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
export const pickPictures = (multiple = true) => pickFiles(multiple, PICTURE_TYPES, "Picture from a file");

/** Ask for files (of any kind without `accept`); never resolves when the dialog is closed without one. */
export function pickFiles(multiple = true, accept = "", label = "Files to keep with the note"): Promise<File[]> {
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    if (accept) input.accept = accept;
    input.multiple = multiple;
    input.hidden = true;
    input.setAttribute("aria-label", label);
    input.onchange = () => {
      resolve([...(input.files ?? [])]);
      input.remove();
    };
    input.oncancel = () => input.remove();
    document.body.appendChild(input);
    input.click();
  });
}

/** Put pictures into the note at the cursor (or at `at`): a placeholder shows each one until the server has it. */
export async function insertImages(editor: Editor, files: File[], at?: number) {
  addPictures(editor, files, at);
}

/** An empty or cut-off file is said in plain words, before it is stored. */
export async function checkPicture(file: File): Promise<void> {
  if (!file.size) throw new Error("that file is empty.");
  if (typeof createImageBitmap !== "function") return;
  try {
    (await createImageBitmap(file)).close();
  } catch {
    throw new Error("that file can’t be read as a picture. It may be cut off.");
  }
}

/** Words copied together with their picture (Word, Excel): the words are what was meant. A file's name is not such words. */
export function wordsWithPicture(dt: DataTransfer | null | undefined, files: File[]): boolean {
  const text = dt?.getData("text/plain").trim() ?? "";
  return !!text && !files.some((f) => text.endsWith(f.name));
}
