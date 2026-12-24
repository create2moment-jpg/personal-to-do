/** A line for a note from quick capture (B-127): which text is one, adding it, and the targets used last. */

import type { QueryClient } from "@tanstack/react-query";
import { api } from "./api";
import type * as Api from "./api.gen";
import { holdNote } from "./noteHold";
import { allSavers, peekOutboxes } from "./noteSaver";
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

const pause = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const WAIT_MS = 8000;

/**
 * Wait until no editor of this browser holds text of the note that is not stored: an editor of this window is asked to
 * save now, one of another window saves by itself. After a while the change is refused.
 */
async function whenSaved(id: string, title: string) {
  const until = Date.now() + WAIT_MS;
  for (;;) {
    const here = allSavers().filter((s) => s.noteId === id && !s.idle);
    const stuck = here.some((s) => s.state === "conflict" || s.state === "deleted");
    if (!stuck) for (const s of here) await s.flush();
    if (!hasUnsavedText(id)) return;
    if (stuck || Date.now() > until) throw new Error(`“${title}” has text that is not saved yet. Open it so it is saved, then try again.`);
    await pause(150);
  }
}

/** Typed text that is not stored: our own hold on the note does not count. */
const typed = (id: string) => allSavers().some((s) => s.noteId === id && !s.idle) || peekOutboxes(id).some((e) => Object.values(e.entry.pending ?? {}).some((v) => v !== undefined));

/**
 * Hold the note once everything typed into it is stored. A key pressed just before reaches the editor a moment later:
 * look again after that moment, and when something came, let it be saved first.
 */
async function holdWhenSaved(id: string, title: string): Promise<() => void> {
  for (;;) {
    await whenSaved(id, title);
    const release = holdNote(id);
    await pause(60);
    if (!typed(id)) return release;
    release();
  }
}

/** Change a note from outside its editor: nobody types into it until the answer is shown there. */
async function withNote<T extends { note: Api.NoteOut | null }>(qc: QueryClient, id: string | null, title: string, work: () => Promise<T>): Promise<T> {
  const release = id ? await holdWhenSaved(id, title) : () => undefined;
  try {
    const answer = await work();
    const note = answer.note;
    if (note) {
      await qc.cancelQueries({ queryKey: keys.note(note.id) }); // a read that started before this would bring the older text back
      qc.setQueryData(keys.note(note.id), note);
      void qc.invalidateQueries({ queryKey: keys.versions(note.id) });
    } else if (id) void qc.invalidateQueries({ queryKey: keys.note(id) });
    for (const k of ["notes", "note-titles", "note-connections", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
    return answer;
  } finally {
    await pause(0); // the editor has taken the new text by then, and the next line finds the note free
    release();
  }
}

export async function addNoteLine(qc: QueryClient, ask: Api.NoteLineIn, plan: Api.NoteLinePlanOut, sending?: () => void): Promise<Api.AddedLineOut> {
  const added = await withNote(qc, plan.note_id, plan.title, () => (sending?.(), api.addNoteLine(ask)));
  if (!added.note.locked) keepTargets([added.note.id, ...recentTargets().filter((i) => i !== added.note.id)]);
  return added;
}

/** True when the note made for the line went with it. */
export async function undoNoteLine(qc: QueryClient, a: Api.AddedLineOut, sending?: () => void): Promise<boolean> {
  const { line, at, above, count, made_note, made_heading, before } = a;
  const undone = await withNote(qc, a.note.id, a.title, () => (sending?.(), api.undoNoteLine({ note_id: a.note.id, rev: a.note.rev, before, line, at, above, count, made_note, made_heading })));
  return undone.note === null;
}

/** Where the line goes, in words. */
export function whereText(p: Api.NoteLinePlanOut): string[] {
  const out = [`${p.title}${p.new_note ? " (new)" : ""}`];
  if (p.heading) out.push(p.new_heading ? `new heading “${p.heading}”` : `heading “${p.heading}”`);
  else out.push("the whole note");
  out.push(p.first && !p.new_heading && !p.new_note ? "first" : "last");
  return out;
}
