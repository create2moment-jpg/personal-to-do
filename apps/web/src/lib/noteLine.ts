/** A line for a note from quick capture (B-127): which text is one, adding it, and the targets used last. */

import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type * as Api from "./api.gen";
import { holdNote } from "./noteHold";
import { allSavers } from "./noteSaver";
import { keys } from "./queries";
import { hasUnsavedText } from "./unsavedNote";

export * from "./noteLineText";

const RECENT = "ppos-line-targets";

/** Ids of the last three notes written to, on this computer. Never a locked note, and no words of any. */
export function recentTargets(): string[] {
  try {
    const v: unknown = JSON.parse(localStorage.getItem(RECENT) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string").slice(0, 3) : [];
  } catch {
    return [];
  }
}

export function keepTargets(ids: string[]) {
  try {
    localStorage.setItem(RECENT, JSON.stringify(ids.slice(0, 3)));
  } catch {
    /* no storage: nothing is remembered */
  }
}

/**
 * Change a note from outside its editor: text waiting in an editor of this window is saved first, any text that
 * can't be is left alone (the change waits), and nobody types into the note until the answer is shown in it.
 */
async function withNote(qc: QueryClient, id: string | null, title: string, work: () => Promise<Api.NoteOut>) {
  let release = () => undefined as void;
  if (id) {
    for (const s of allSavers()) if (s.noteId === id && !s.idle) await s.flush();
    if (hasUnsavedText(id)) throw new Error(`“${title}” has text that is not saved yet. Open it so it is saved, then try again.`);
    release = holdNote(id);
  }
  try {
    const note = await work();
    await qc.cancelQueries({ queryKey: keys.note(note.id) }); // a read that started before this would bring the older text back
    qc.setQueryData(keys.note(note.id), note);
    for (const k of ["notes", "note-titles", "note-connections", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
    void qc.invalidateQueries({ queryKey: keys.versions(note.id) });
    return note;
  } finally {
    setTimeout(release); // the editor has taken the new text by then
  }
}

export async function addNoteLine(qc: QueryClient, ask: Api.NoteLineIn, plan: Api.NoteLinePlanOut): Promise<Api.AddedLineOut> {
  let added: Api.AddedLineOut | undefined;
  await withNote(qc, plan.note_id, plan.title, async () => (added = await api.addNoteLine(ask)).note);
  if (!added!.note.locked) keepTargets([added!.note.id, ...recentTargets().filter((i) => i !== added!.note.id)]);
  return added!;
}

export const undoNoteLine = (qc: QueryClient, a: Api.AddedLineOut) =>
  withNote(qc, a.note.id, a.title, () => api.undoNoteLine({ note_id: a.note.id, rev: a.note.rev, before: a.before, line: a.line }));

/** Where the line goes, in words. */
export function whereText(p: Api.NoteLinePlanOut): string[] {
  const out = [`${p.title}${p.new_note ? " (new)" : ""}`];
  if (p.heading) out.push(p.new_heading ? `new heading “${p.heading}”` : `heading “${p.heading}”`);
  else out.push("the whole note");
  out.push(p.first && !p.new_heading && !p.new_note ? "first" : "last");
  return out;
}
