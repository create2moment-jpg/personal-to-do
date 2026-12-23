/**
 * Which answer about the lock counts. Answers can come late: one that was asked for before an unlock says "closed" when the
 * lock is open again (and the other way round). So every question gets a number when it is asked, and what is known for sure
 * (this page unlocked, a locked board could be read, "Lock now") gets one too. An answer counts only when it was asked for
 * after the last thing that is known to contradict it.
 */
let clock = 0;
let opened = 0;
let closed = 0;

/** A number for "now", to be taken when something is asked. */
export const lockClock = (): number => ++clock;
/** The lock was open then (for something asked earlier: the number from when it was asked). */
export function lockWasOpen(at = lockClock()): void {
  opened = Math.max(opened, at);
}
/** The lock was closed then. */
export function lockWasClosed(at = lockClock()): void {
  closed = Math.max(closed, at);
}

interface Answer {
  unlocked: boolean;
  /** When it was asked for. */
  asked?: number;
}
export const stillCounts = (s: Answer): boolean => (s.asked ?? 0) > (s.unlocked ? closed : opened);

/** Ask, and ask again when the answer was overtaken. */
export async function askInOrder<T extends Answer>(ask: () => Promise<T>): Promise<T> {
  for (let n = 0; ; n++) {
    const asked = lockClock();
    const s = { ...(await ask()), asked };
    if (stillCounts(s) || n === 4) return s;
  }
}
