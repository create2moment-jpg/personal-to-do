/** Screens with edits that are not on the server yet say so here, so nothing reloads the page under them. */
const sources = new Map<symbol, () => boolean>();

/** Register a "do I hold unsaved work?" check; returns the function that removes it. */
export function registerUnsaved(check: () => boolean): () => void {
  const key = Symbol("unsaved");
  sources.set(key, check);
  return () => void sources.delete(key);
}

export function hasUnsavedWork(): boolean {
  for (const check of sources.values()) if (check()) return true;
  return false;
}
