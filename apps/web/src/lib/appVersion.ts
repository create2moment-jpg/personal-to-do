/**
 * Which version of the app this page was loaded from (B-111). Every state-changing call names it, and the server
 * refuses one from before an update, so a page left open cannot write with old code. The health answer (asked
 * every few seconds) tells when the server moved on; the page then offers to reload.
 */

let loaded: string | null = null;
let outdated = false;
let lastSave = false;
const listeners = new Set<() => void>();

export function markOutdated(): void {
  if (outdated) return;
  outdated = true;
  listeners.forEach((f) => f());
}

/** The version a health answer names. The first one seen is this page's own. */
export function seeBuild(build: string | undefined): void {
  if (!build) return;
  if (loaded === null) loaded = build;
  else if (build !== loaded) markOutdated();
}

export const isOutdated = () => outdated;
export function subscribeOutdated(f: () => void): () => void {
  listeners.add(f);
  return () => void listeners.delete(f);
}

/** The version to send with a change; none while the person's last save before a reload goes out. */
export const buildToSend = (): string | null => (lastSave ? null : loaded);

export async function lettingSavesThrough<T>(work: () => Promise<T>): Promise<T> {
  lastSave = true;
  try {
    return await work();
  } finally {
    lastSave = false;
  }
}
