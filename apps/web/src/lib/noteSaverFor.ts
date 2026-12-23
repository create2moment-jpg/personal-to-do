/** The one saver of a note of the app, wherever it is edited: the note pane and the small window share it. */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "./api";
import { createNoteCopy } from "./lockedCopy";
import { type Changes, NoteSaver, saverFor } from "./noteSaver";
import { keys } from "./queries";
import { copyKey } from "./recoveryCopy";
import type { Note } from "./types";

/** A save went through: the stored note is the truth for everything that shows it. */
export function afterSave(qc: QueryClient, n: Note) {
  void qc.cancelQueries({ queryKey: keys.note(n.id) }); // a refetch that started before this save would bring the older text back
  qc.setQueryData(keys.note(n.id), n);
  for (const k of ["notes", "note-titles", "note-connections", "note-graph", "open-points"]) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: keys.versions(n.id) });
  if (n.links_updated) {
    void qc.invalidateQueries({ queryKey: ["note"] }); // notes whose [[links]] were rewritten: any open pane reloads them
    toast.success(`Updated links in ${n.links_updated} note${n.links_updated === 1 ? "" : "s"}`, { description: "Every [[link]] to the old title now points here." });
  }
  if (n.links_locked) toast.warning(`${n.links_locked} locked note${n.links_locked === 1 ? "" : "s"} can’t be checked`, { description: "If they link to the old title, unlock them to update those links." });
}

export function noteSaverFor(noteId: string, qc: QueryClient): NoteSaver<Note> {
  return saverFor<Note>(
    noteId,
    () =>
      new NoteSaver<Note>(noteId, {
        stored: () => api.note(noteId),
        send: (changes, o) => api.updateNote(noteId, { ...(changes as Partial<Note>), snapshot: o.snapshot || undefined, base_rev: o.baseRev, reason: o.reason }, o.unloading),
        onSaved: (n) => afterSave(qc, n),
      }),
  );
}

/** The editor is closed and its text could not go into the note: it is kept as a note of its own. */
export function rescueNote(noteId: string, qc: QueryClient) {
  return (unsaved: Changes, why: "conflict" | "deleted") => {
    const was = qc.getQueryData<Note>(keys.note(noteId))?.title ?? "Note";
    return createNoteCopy(noteId, { title: unsaved.title ?? was, copy_label: "unsaved copy", body: unsaved.body ?? "", client_key: copyKey(`rescue:${noteId}`, unsaved.title ?? was, unsaved.body ?? "") }).then(() => {
      void qc.invalidateQueries({ queryKey: ["notes"] });
      toast.warning(`“${was}” was ${why === "deleted" ? "deleted" : "changed"} elsewhere; your latest text was kept as a new note`, { duration: 10_000 });
    });
  };
}
