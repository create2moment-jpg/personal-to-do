/**
 * Copies of a locked note's text are locked too: one helper for every place that keeps typed text as a new note, plus
 * what has to happen to browser copies when a note is locked or the lock is opened.
 */
import { api } from "./api";
import { requestUnlock } from "./lock";
import { onLockSignal } from "./lockSignal";
import { planRecovery } from "./noteRecover";
import { allSavers, claimOutboxes, isSecretNote, peekOutboxes, setSecretNote, wasLockedNote } from "./noteSaver";
import { copyKey, retryKeeping } from "./recoveryCopy";
import type { Note } from "./types";

onLockSignal((s) => {
  if (s.type !== "item-locked" || s.kind !== "note") return;
  setSecretNote(s.id, true); // drops this window's readable copy too
});

/** Was this note locked, as far as this window or the server (the note, or its copy in the trash) knows? */
export async function noteIsLocked(id: string): Promise<boolean> {
  if (isSecretNote(id)) return true;
  try {
    return !!(await api.note(id)).locked;
  } catch (e) {
    if ((e as { status?: number }).status !== 404) throw e; // not knowing is not "unlocked"
    const trash = await api.deletedNotes({ ids: [id] });
    return trash.items.some((n) => !!n.locked) || wasLockedNote(id); // deleted for good: what this browser remembers
  }
}

export type NewCopy = Parameters<typeof api.createNote>[0];

/** Keep text of the note `sourceId` as a new note. `ask`: a person is waiting, so open the unlock dialog if needed. */
export async function createNoteCopy(sourceId: string, data: NewCopy, opts: { ask?: boolean } = {}): Promise<Note> {
  const locked = await noteIsLocked(sourceId);
  if (!locked) return api.createNote(data);
  if (opts.ask && !(await api.lockStatus()).unlocked && !(await requestUnlock("Unlock to keep this text as a locked note."))) {
    throw new Error("The lock is closed. Your text is kept here — unlock and try again.");
  }
  return api.createNote({ ...data, locked: true });
}

/**
 * Before a note is locked: what closed tabs left readable in this browser is put back first. False when something is still
 * kept after a moment (another window is typing, or saving fails): the caller must not lock then.
 */
export async function readableCopiesGone(id: string, recover: () => void, ms = 6000): Promise<boolean> {
  const until = Date.now() + ms;
  for (;;) {
    recover();
    if (!peekOutboxes(id).length) return true;
    if (Date.now() > until) return false;
    await new Promise((r) => setTimeout(r, 250));
  }
}

/** Notes (not book pages) with an entry in browser storage. */
function storedNoteIds(): string[] {
  const prefix = "ppos.note-outbox.";
  try {
    const ids = Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && !k.startsWith(`${prefix}book:`))
      .map((k) => k.slice(prefix.length).split(".")[0]!);
    return [...new Set(ids)];
  } catch {
    return [];
  }
}

/** True while this stored entry is still there (a discarded one must not be turned into a note later). */
export function stillKept(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return true;
  }
}

export type Kept = { key: string; body?: string | undefined };

/** The first lines of kept texts, to show before the person discards them. */
export function firstLines(kept: Kept[]): string {
  const texts = [...new Set(kept.map((k) => k.body?.trim()).filter((b): b is string => !!b))];
  return texts
    .map((t) => {
      const head = t.split("\n").filter((l) => l.trim()).slice(0, 3).join(" / ");
      return `“${head.length > 160 ? `${head.slice(0, 160)}…` : head}”`;
    })
    .join(", ");
}

/** Discard what was shown: an entry whose text changed since then is left alone. A copy still being made from it stops. */
export function discardSeen(kept: Kept[]) {
  for (const k of kept) {
    try {
      const raw = localStorage.getItem(k.key);
      if (raw && (JSON.parse(raw) as { pending?: { body?: string } }).pending?.body === k.body) localStorage.removeItem(k.key);
    } catch {
      /* unreadable or blocked: left alone */
    }
  }
  retryKeeping(); // the jobs see that their entry is gone
}

/** Notes on screen (locked panel or editor): their editor restores their entry itself. */
const shown = new Map<string, number>();
export function showNote(id: string): () => void {
  shown.set(id, (shown.get(id) ?? 0) + 1);
  return () => {
    const n = (shown.get(id) ?? 1) - 1;
    if (n) shown.set(id, n);
    else shown.delete(id);
  };
}

let running = false;
/** The lock was opened: old readable entries of locked notes that are not open are put back (or kept as locked copies). */
export async function recoverLockedEntries(changed: (id: string) => void): Promise<void> {
  if (running) return;
  running = true;
  try {
    const open = new Set(allSavers().map((s) => s.noteId));
    const ids = storedNoteIds().filter((id) => !open.has(id)); // dismissed ones too: they are still readable
    for (const id of ids) {
      let note: Note;
      try {
        note = await api.note(id);
      } catch {
        continue; // deleted or unreachable: the start-up notice offers it
      }
      if (!note.locked || note.sealed || shown.has(id)) continue; // shown: opened since the list was made
      setSecretNote(id, true);
      for (const r of claimOutboxes(id, { ownIsLeftover: true })) {
        try {
          const plan = planRecovery(r.entry, note, false);
          if (plan.kind === "queue") {
            note = await api.updateNote(id, { ...(plan.changes as Partial<Note>), base_rev: note.rev });
            changed(id);
          }
          else if (plan.kind === "copy") await createNoteCopy(id, { title: note.title, copy_label: "unsaved copy", body: plan.body, client_key: copyKey(`recover:${r.key}`, plan.body) });
          r.done();
        } catch {
          r.release(); // still there for the next time
        }
      }
    }
  } finally {
    running = false;
  }
}
