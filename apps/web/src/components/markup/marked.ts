/**
 * Pictures marked up in a note that is not saved yet. Loading the other window's text must not drop one without a word,
 * and must not leave the picture it was made from in sight (people black things out): it takes that one's place,
 * or goes to the end when none of them is in the loaded text.
 */
import type { Editor } from "@tiptap/core";
import { toast } from "sonner";
import { markedSettled } from "../../lib/markedAway";
import { setPicture } from "../editor/pictureView";

interface Marked {
  /** What this picture was made from, newest first: the last mark-up before it, then back to the original. */
  from: string[];
  /** Which one of that picture in the note it is, when the note holds it more than once. */
  nth: number;
}
const made = new Map<string, Marked>(); // note + new address
const held = new Map<string, Set<string>>(); // note -> the new addresses it does not hold yet
const key = (noteId: string, url: string) => `${noteId}\n${url}`;

/** The pictures of the note that are one of `family`, in their order. */
function places(editor: Editor, family: string[]): { pos: number; src: string }[] {
  const out: { pos: number; src: string }[] = [];
  editor.state.doc.descendants((n, pos) => void (n.type.name === "image" && family.includes(n.attrs.src as string) && out.push({ pos, src: n.attrs.src as string })));
  return out;
}

/** `url` was marked up from the picture `src` at `pos`: call it while the note still shows that one. */
export function noteMarked(editor: Editor, noteId: string, url: string, src: string, pos: number): string[] {
  const from = [src, ...(made.get(key(noteId, src))?.from ?? [])];
  // the ones before it that are the same original, whether they were marked up already or not
  const root = from[from.length - 1]!;
  const same = [root];
  for (const [k, m] of made) if (k.startsWith(`${noteId}\n`) && m.from[m.from.length - 1] === root) same.push(k.slice(noteId.length + 1));
  made.set(key(noteId, url), { from, nth: places(editor, same).filter((p) => p.pos < pos).length });
  return from;
}

export function holdMarked(noteId: string, url: string): void {
  held.set(noteId, (held.get(noteId) ?? new Set<string>()).add(url));
}
export const forgetMarked = (noteId: string, url: string) => void held.get(noteId)?.delete(url);

/** After the stored text was loaded over `mine`. */
export function keepMarked(editor: Editor, noteId: string, mine: string, loaded: string): void {
  for (const url of held.get(noteId) ?? []) {
    forgetMarked(noteId, url);
    if (!mine.includes(url)) markedSettled(noteId, url); // taken out by the person
    if (!mine.includes(url) || loaded.includes(url)) continue;
    const { from, nth } = made.get(key(noteId, url))!;
    const all = places(editor, [url, ...from]);
    const at = (all[nth] && from.includes(all[nth].src) ? all[nth] : all.filter((p) => from.includes(p.src)).pop())?.pos;
    if (at !== undefined) setPicture(editor, at, { src: url });
    else editor.commands.insertContentAt(editor.state.doc.content.size, { type: "paragraph", content: [{ type: "image", attrs: { src: url } }] });
    toast.warning("The marked-up picture was kept", { description: at !== undefined ? "It is in the loaded text, in the place of the old one." : "It is at the end of the loaded text.", duration: 12_000 });
  }
}
