/** Where a pasted picture can go (B-151). Nothing here holds a picture for longer than the question. */

export type PictureTarget = "board" | "new" | "journal" | "last";

export const PICTURES_EVENT = "ppos:pictures";

/** Show the preview that asks where the pictures go; with no files it waits for a paste or a file. */
export const offerPictures = (files: File[]) => window.dispatchEvent(new CustomEvent<File[]>(PICTURES_EVENT, { detail: files }));

type OnBoard = (file: File, line: string) => Promise<boolean>;
let board: OnBoard | null = null;
/** The open board takes pictures while it can be edited. */
export function offerBoard(place: OnBoard): () => void {
  board = place;
  return () => {
    if (board === place) board = null;
  };
}
export const boardTarget = () => board;

const LAST = "ppos-note-last";
const CHOICE = "ppos-picture-target";
const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};
const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    /* storage blocked: not remembered */
  }
};
/** The note opened last: only its id is kept. */
export const rememberNote = (id: string) => write(LAST, id);
export const lastNote = () => read(LAST);
/** The target chosen last, kept apart for boards so a board stays the first choice on a board. */
export const rememberChoice = (onBoard: boolean, t: PictureTarget) => write(onBoard ? `${CHOICE}-board` : CHOICE, t);
export function preselect(onBoard: boolean, offered: PictureTarget[]): PictureTarget {
  const was = read(onBoard ? `${CHOICE}-board` : CHOICE) as PictureTarget | null;
  if (was && offered.includes(was)) return was;
  return offered.includes("board") ? "board" : "new";
}
