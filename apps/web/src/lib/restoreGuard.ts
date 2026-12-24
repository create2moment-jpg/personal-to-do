/** Set when the data was replaced by a restore (in this or another tab): saving what this tab
 *  still shows would write stale state over the restored data, so writes are refused until it
 *  reloads. The health answer tells (every few seconds), and sooner any answer of the server:
 *  each names the state of the data it was read from, each change of this page names the state
 *  the page was loaded from, and the server refuses one from before a restore. */
let restored = false;
let loaded: string | null = null;
const listeners = new Set<() => void>();

export const RESTORED_MESSAGE = "Data was restored — reload this page before saving anything";

export const markRestored = () => {
  if (restored) return;
  restored = true;
  listeners.forEach((f) => f());
};
export const isRestored = () => restored;
export function subscribeRestored(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** The state of the data an answer names. The first one seen is what this page shows. */
export function seeData(state: string | null | undefined): void {
  if (!state) return;
  if (loaded === null) loaded = state;
  else if (state !== loaded) markRestored();
}
/** To send with a change; null before the first answer (then this page shows nothing yet). */
export const dataToSend = () => loaded;

/** Refused because of a restore: surely nothing was written. */
export const isRestoredError = (e: unknown) => e instanceof Error && e.message === RESTORED_MESSAGE;
