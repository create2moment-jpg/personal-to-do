import { isHeld } from "./noteHold";
import { allSavers, peekOutboxes } from "./noteSaver";

/**
 * Has this note text that is not stored yet, in an editor of this window or of another one of this browser? A change
 * from outside the editor (a tick in the open points) waits for it.
 */
export function hasUnsavedText(id: string): boolean {
  if (isHeld(id)) return true; // its text is on the way to or from another note
  if (allSavers().some((s) => s.noteId === id && !s.idle)) return true;
  return peekOutboxes(id).some((e) => Object.values(e.entry.pending ?? {}).some((v) => v !== undefined));
}
