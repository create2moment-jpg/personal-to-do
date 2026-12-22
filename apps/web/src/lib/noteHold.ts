/**
 * Notes that nobody may type into for a moment: their text is on its way to or from another note, and the answer is not known yet.
 * Kept here and not in the editor, so that it still holds after leaving the note and coming back.
 */
const held = new Map<string, number>();
const listeners = new Set<() => void>();
const say = () => listeners.forEach((f) => f());

export const isHeld = (id: string) => held.has(id);

export function onHold(fn: () => void): () => void {
  listeners.add(fn);
  return () => void listeners.delete(fn);
}

/** Read-only until the returned function is called. */
export function holdNote(id: string): () => void {
  held.set(id, (held.get(id) ?? 0) + 1);
  say();
  let on = true;
  return () => {
    if (!on) return;
    on = false;
    const left = held.get(id)! - 1;
    if (left) held.set(id, left);
    else held.delete(id);
    say();
  };
}
