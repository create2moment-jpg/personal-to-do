import { type Changes, type OutboxEntry, sameText } from "./noteSaver";

/**
 * What to do with text another tab (closed or crashed) or an earlier load left in the outbox.
 * - `drop`: nothing to recover (it was saved after all).
 * - `queue`: the note is still as that text was typed on top of: type it back in and save it.
 * - `copy`: the note moved on since, so the text goes to a note of its own (never merged blindly, never dropped).
 * `ask`: a title, kind, tags or rating typed over something that changed since: the person says which one stays.
 */
export type RecoveryPlan = ({ kind: "drop" } | { kind: "queue"; changes: Changes } | { kind: "copy"; body: string }) & { ask?: Changes };

export interface StoredNote extends Omit<Changes, "body" | "title"> {
  body: string;
  title: string;
  rev?: number;
}

const FIELDS = ["title", "kind", "tags", "rating"] as const;
type Field = (typeof FIELDS)[number];

function same(field: Field, a: unknown, b: unknown): boolean {
  if (field === "title") return String(a ?? "").trim().replace(/\s+/g, " ") === String(b ?? "").trim().replace(/\s+/g, " ");
  return JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
}

export function planRecovery(entry: OutboxEntry, stored: StoredNote, saverHasText: boolean): RecoveryPlan {
  const { pending } = entry;
  const steps = entry.rev !== undefined && stored.rev !== undefined ? stored.rev - entry.rev : undefined;

  const write: Changes = {};
  const ask: Changes = {};
  for (const f of FIELDS) {
    if (pending[f] === undefined || same(f, pending[f], stored[f])) continue; // it had arrived
    // One revision on with the value it was typed over: something else changed. Further on, it may have arrived and been put back.
    const untouched = steps === 0 || (steps === 1 && entry.was !== undefined && f in entry.was && same(f, entry.was[f], stored[f]));
    Object.assign(untouched && !saverHasText ? write : ask, { [f]: pending[f] });
  }
  const asked = Object.keys(ask).length ? { ask } : {};
  const queue = (changes: Changes): RecoveryPlan => (Object.keys(changes).length ? { kind: "queue", changes, ...asked } : { kind: "drop", ...asked });

  if (pending.body === undefined || sameText(stored.body, pending.body)) return queue(write); // saved after all
  // The old text, but two or more revisions on: what was typed had arrived, and somebody put the old text back since.
  const putBack = steps !== undefined && steps > 1;
  const based = (sameText(stored.body, entry.known) && !putBack) || sameText(stored.body, entry.sending); // the note is as the typing started from
  if (based && !saverHasText) return queue({ ...write, body: pending.body });
  return { kind: "copy", body: pending.body, ...(Object.keys({ ...write, ...ask }).length ? { ask: { ...write, ...ask } } : {}) };
}

/**
 * The same text is already on its way into the note (two pages that crashed with it): no copy of it is needed. The
 * entry goes once that save is through.
 */
export function onItsWay(pending: Changes, unsaved: Changes): boolean {
  const fields = Object.keys(pending) as (keyof Changes)[];
  return fields.length > 0 && fields.every((f) => unsaved[f] !== undefined && (f === "body" ? sameText(unsaved.body, pending.body) : JSON.stringify(unsaved[f]) === JSON.stringify(pending[f])));
}
