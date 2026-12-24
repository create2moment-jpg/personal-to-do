/** The one saver of a note of the app, wherever it is edited: the note pane and the small window share it. */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { lockFoundShut, onUnlocked, requestUnlock } from "./lock";
import { createNoteCopy } from "./lockedCopy";
import { sendLockSignal } from "./lockSignal";
import { allSavers, type Changes, isSecretNote, NoteSaver, saverFor, setSecretNote } from "./noteSaver";
import { keys, sayRenamedLinks } from "./queries";
import { copyKey } from "./recoveryCopy";
import type { Note } from "./types";

/** A save went through: the stored note is the truth for everything that shows it. */
export function afterSave(qc: QueryClient, n: Note) {
  void qc.cancelQueries({ queryKey: keys.note(n.id) }); // a refetch that started before this save would bring the older text back
  qc.setQueryData(keys.note(n.id), n);
  for (const k of ["notes", "note-titles", "note-connections", "note-graph", "open-points"]) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: keys.versions(n.id) });
  if (n.links_updated) void qc.invalidateQueries({ queryKey: ["note"] }); // notes whose [[links]] were rewritten: any open pane reloads them
  sayRenamedLinks(n);
  if (n.links_locked) toast.warning(`${n.links_locked} locked note${n.links_locked === 1 ? "" : "s"} can’t be checked`, { description: "If they link to the old title, unlock them to update those links." });
}

/**
 * A save was refused because the note is locked and the lock closed: the same is done as when that is heard of another way.
 * No readable copy stays in this browser, its words leave the screen (the panel with "Unlock" takes their place), and the
 * typed text waits in this page. The password box is not opened: it would take the letters still being typed.
 */
function lockedUnderTheWriter(noteId: string, qc: QueryClient) {
  lockFoundShut();
  if (isSecretNote(noteId)) return void qc.invalidateQueries({ queryKey: ["lock"] }); // known locked: it is the lock that closed
  setSecretNote(noteId, true);
  sendLockSignal({ type: "item-locked", kind: "note", id: noteId });
}

export function noteSaverFor(noteId: string, qc: QueryClient): NoteSaver<Note> {
  return saverFor<Note>(
    noteId,
    () =>
      new NoteSaver<Note>(noteId, {
        stored: () => api.note(noteId),
        send: (changes, o) =>
          api.updateNote(noteId, { ...(changes as Partial<Note>), snapshot: o.snapshot || undefined, base_rev: o.baseRev, reason: o.reason, keep_stored: o.overwrite }, o.unloading, false).catch((e: unknown) => {
            if ((e as { status?: number }).status === 423) lockedUnderTheWriter(noteId, qc);
            throw e;
          }),
        onSaved: (n) => afterSave(qc, n),
      }),
  );
}

/** The editor is closed and its text could not go into the note: it is kept as a note of its own. */
export function rescueNote(noteId: string, qc: QueryClient) {
  return (unsaved: Changes, why: "conflict" | "deleted") => {
    // the cache may have dropped the note (the lock closed): the saver still knows its title
    const was = qc.getQueryData<Note>(keys.note(noteId))?.title ?? allSavers().find((s) => s.noteId === noteId)?.label ?? "Note";
    return createNoteCopy(noteId, { title: unsaved.title ?? was, copy_label: "unsaved copy", body: unsaved.body ?? "", client_key: copyKey(`rescue:${noteId}`, unsaved.title ?? was, unsaved.body ?? "") }).then(() => {
      void qc.invalidateQueries({ queryKey: ["notes"] });
      const which = isSecretNote(noteId) ? "A locked note" : `“${was}”`; // its name is only in the locked copy
      toast.warning(`${which} was ${why === "deleted" ? "deleted" : "changed"} elsewhere; your latest text was kept as a new note`, { duration: 10_000 });
    });
  };
}

/**
 * The place that typed into a note was left: if the text could not be stored because the lock closed, it is said, and saved
 * once the lock is open (``saveOnceUnlocked``).
 */
export async function sayIfWaitingForLock(noteId: string, qc: QueryClient): Promise<void> {
  const saver = allSavers().find((s) => s.noteId === noteId) as NoteSaver<Note> | undefined;
  if (!saver || saver.idle || (await saver.flush()) || !isSecretNote(noteId)) return;
  const lock = await qc.fetchQuery({ queryKey: ["lock"], queryFn: api.lockStatus, staleTime: 0 }).catch(() => null);
  if (lock && !lock.unlocked) saveOnceUnlocked(saver);
}

const waiting = new Set<NoteSaver<Note>>();
/**
 * The editor that typed into a locked note is gone and the lock closed before the text was saved: it is held by this
 * page only. Say so, and save it as soon as the lock is open again, wherever it was opened.
 */
export function saveOnceUnlocked(saver: NoteSaver<Note>) {
  lockFoundShut();
  if (waiting.has(saver)) return;
  waiting.add(saver);
  const id = `waiting-${saver.noteId}`;
  const retry = () => void saver.retryNow();
  const off = onUnlocked(retry);
  const timer = window.setInterval(() => {
    if (saver.idle) return done(); // saved or dealt with another way
    void api.lockStatus().then((s) => s.unlocked && retry(), () => undefined);
  }, 5000);
  const done = () => {
    waiting.delete(saver);
    window.clearInterval(timer);
    off();
    toast.dismiss(id);
  };
  saver.whenSaved(done);
  toast.warning("What you typed last into a locked note is not saved yet", {
    id,
    duration: Infinity,
    description: "The lock closed. It is held by this page only: unlock to save it, and keep the page open until then.",
    action: { label: "Unlock", onClick: () => void requestUnlock("Unlock to save what you typed.").then((ok) => ok && retry()) },
  });
}
