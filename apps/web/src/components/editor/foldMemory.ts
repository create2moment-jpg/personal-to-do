/**
 * Which parts of which note are folded: a preference of this browser, never part of the note. Only short check numbers are kept,
 * no text of the note; for a locked note nothing is kept at all.
 */
const KEY = "ppos-note-folds";
const NOTES = 200; // the notes folded longest ago are forgotten first

type Stored = Record<string, Record<string, 0 | 1>>;

const read = (): Stored => {
  try {
    const all = JSON.parse(localStorage.getItem(KEY) ?? "{}") as Stored;
    return all && typeof all === "object" && !Array.isArray(all) ? all : {};
  } catch {
    return {};
  }
};

/** A short number for a text (FNV-1a). Two texts with the same number would only share a fold. */
export function brief(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 0x01000193);
  return (h >>> 0).toString(36);
}

export function recallFolds(noteId: string): Map<string, boolean> {
  const one = read()[noteId];
  return new Map(Object.entries(one && typeof one === "object" ? one : {}).map(([k, v]) => [k, v === 1]));
}

export function rememberFolds(noteId: string, folds: Map<string, boolean>) {
  try {
    const all = read();
    if (!folds.size && !(noteId in all)) return;
    delete all[noteId]; // the newest goes last
    if (folds.size) all[noteId] = Object.fromEntries([...folds].map(([k, v]) => [k, v ? 1 : 0]));
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(Object.entries(all).slice(-NOTES))));
  } catch {
    /* no room or not allowed: folds last until the page is closed */
  }
}
