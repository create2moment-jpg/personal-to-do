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
export const isSvg = (f: Blob & { name?: string }) => f.type === "image/svg+xml" || /\.svg$/i.test(f.name ?? "");

/** Where no file can be kept: said out loud that nothing was added, and why. */
export function explainUnsupported(files: (Blob & { name?: string })[]) {
  const svg = files.some(isSvg);
  toast.warning(svg ? "The SVG was not added" : "That picture type can’t be added here", {
    description: svg ? "An SVG can carry scripts, so it is not shown as a picture. A note’s text keeps it as a file; or add it as a PNG or JPEG." : "Use a PNG, JPEG, GIF or WebP picture.",
  });
}

/** A note keeps such a file (B-154); said, because a picture was expected. */
export function explainKept(files: File[]) {
  const odd = files.filter((f) => !isPicture(f) && (isSvg(f) || f.type.startsWith("image/")));
  if (!odd.length) return;
  const svg = odd.some(isSvg);
  toast(svg ? "The SVG is kept as a file, not shown" : "Kept as a file, not shown as a picture", {
    description: svg ? "It can carry scripts, so it is never opened here. Click it to save a copy." : "Only PNG, JPEG, GIF and WebP are shown in a note.",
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
  if (isSvg(file)) throw new Error("an SVG can carry scripts, so it is not shown as a picture.");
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
