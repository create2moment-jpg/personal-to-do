/**
 * Copies of a locked note's text are locked too: one helper for every place that keeps typed text as a new note, plus
 * what has to happen to browser copies when a note is locked or the lock is opened.
 */
import { api } from "./api";
import { requestUnlock } from "./lock";
import { onLockSignal } from "./lockSignal";
import { planRecovery } from "./noteRecover";
import { allSavers, claimOutboxes, isSecretNote, peekOutboxes, setSecretNote } from "./noteSaver";
import { copyKey } from "./recoveryCopy";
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
    return trash.items.some((n) => !!n.locked);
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

let running = false;
/** The lock was opened: old readable entries of locked notes that are not open are put back (or kept as locked copies). */
export async function recoverLockedEntries(): Promise<void> {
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
      if (!note.locked || note.sealed) continue;
      setSecretNote(id, true);
      for (const r of claimOutboxes(id, { ownIsLeftover: true })) {
        try {
          const plan = planRecovery(r.entry, note, false);
          if (plan.kind === "queue") note = await api.updateNote(id, { ...(plan.changes as Partial<Note>), base_rev: note.rev });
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
