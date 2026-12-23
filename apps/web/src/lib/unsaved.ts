/** Screens with edits that are not on the server yet say so here, so nothing reloads the page under them. */
const sources = new Map<symbol, () => boolean>();

/** Register a "do I hold unsaved work?" check; returns the function that removes it. */
export function registerUnsaved(check: () => boolean): () => void {
  const key = Symbol("unsaved");
  sources.set(key, check);
  return () => void sources.delete(key);
}

const flushers = new Set<() => unknown>();
/** How to send now what is waiting (before an update, see saveAll.ts). Returns the function that removes it. */
export function registerFlush(flush: () => unknown): () => void {
  flushers.add(flush);
  return () => void flushers.delete(flush);
}
export async function flushRegistered(): Promise<void> {
  await Promise.all([...flushers].map((f) => f()));
}

/** What a message says when the browser could not keep the text (its storage is full or switched off). */
export const NOT_KEPT = "This browser cannot keep a copy (its storage is full or switched off): leave this page open until it is saved.";

const atRisk = new Set<() => boolean>();
/** Closing the page asks first while `check` says that something unsaved is nowhere but on this page. */
export function askBeforeLosing(check: () => boolean): () => void {
  if (!atRisk.size)
    window.addEventListener("beforeunload", (e) => {
      if (![...atRisk].some((c) => c())) return;
      e.preventDefault();
      e.returnValue = "";
    });
  atRisk.add(check);
  return () => void atRisk.delete(check);
}

export function hasUnsavedWork(): boolean {
  for (const check of sources.values()) if (check()) return true;
  return false;
}
