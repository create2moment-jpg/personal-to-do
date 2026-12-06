import { type Changes, type OutboxEntry, sameText } from "./noteSaver";

/**
 * What to do with text another tab (closed or crashed) or an earlier load left in the outbox.
 * - `drop`: nothing to recover (it was saved after all, or it only held a title that is already stored).
 * - `queue`: the note is still as that text was typed on top of: type it back in and save it.
 * - `copy`: the note moved on since, so the text goes to a note of its own (never merged blindly, never dropped).
 */
export type RecoveryPlan = { kind: "drop" } | { kind: "queue"; changes: Changes } | { kind: "copy"; body: string };

export function planRecovery(entry: OutboxEntry, stored: { body: string; title: string }, saverHasText: boolean): RecoveryPlan {
  const { pending } = entry;
  if (pending.body === undefined && pending.title === undefined && pending.kind === undefined && pending.tags === undefined) return { kind: "drop" };
  if (pending.body !== undefined && sameText(stored.body, pending.body)) {
    const { body: _saved, ...rest } = pending;
    return Object.keys(rest).length ? { kind: "queue", changes: rest } : { kind: "drop" }; // saved after all
  }
  if (pending.body === undefined) return { kind: "queue", changes: pending };
  const based = sameText(stored.body, entry.known) || sameText(stored.body, entry.sending); // the note is as the typing started from
  if (based && !saverHasText) return { kind: "queue", changes: pending };
  return { kind: "copy", body: pending.body };
}
