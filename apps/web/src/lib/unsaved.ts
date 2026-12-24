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

/**
 * The one place that knows whether closing or reloading the page would lose something (a board's text behind the lock, a
 * deleted board's words, spoken words, a picture on its way ...), and the only `beforeunload` listener of the app. Whatever
 * holds text or files in memory says so here; nothing adds a listener of its own.
 */
const atRisk = new Set<() => boolean>();
function ask(e: BeforeUnloadEvent) {
  let lose = false;
  // every check runs: some of them put a last copy away while they look
  for (const check of [...atRisk]) {
    try {
      lose = check() || lose;
    } catch {
      lose = true; // not knowing is asking
    }
  }
  if (!lose) return;
  e.preventDefault();
  e.returnValue = "";
}
/** Closing the page asks first while `check` says that something unsaved is nowhere but on this page. Returns the release. */
export function askBeforeLosing(check: () => boolean): () => void {
  if (typeof window === "undefined") return () => undefined;
  window.addEventListener("beforeunload", ask); // the same function: added once
  const own = () => check(); // one entry per call, also when a check is registered twice
  atRisk.add(own);
  return () => void atRisk.delete(own);
}

export function hasUnsavedWork(): boolean {
  for (const check of sources.values()) if (check()) return true;
  return false;
}
