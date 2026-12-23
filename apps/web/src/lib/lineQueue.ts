/**
 * Lines sent from quick capture (B-127) are written one after the other, outside the box. A line that is refused stays
 * in sight (in the box, or in a message), and closing the tab asks while it waits. Nothing of a line is stored here.
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import type { AddedLineOut, NoteLineIn, NoteLinePlanOut, NoteLineShown } from "./api.gen";
import { api } from "./api";
import { errorText } from "./errors";
import { requestUnlock } from "./lock";
import { addNoteLine, undoNoteLine } from "./noteLine";
import { randomId } from "./noteSaver";
import { holdUnload, saveInTurn } from "./saveInTurn";
import { isoDay } from "./util";

const LANE = "note-line";

// ---------------------------------------------------------------- keys
/** The key of a line whose sending failed: sent again it has the same one, so it is never written twice. */
const failed = new Map<string, string>();
export function keyFor(text: string): string {
  const key = failed.get(text) ?? randomId();
  failed.delete(text); // a second line with the same words is a new line
  return key;
}

// ---------------------------------------------------------------- what was shown
export const shownOf = (p: NoteLinePlanOut): NoteLineShown => ({ note_id: p.note_id, new_note: p.new_note, heading: p.heading, new_heading: p.new_heading, first: p.first });

const noteKey = (p: NoteLinePlanOut) => (p.journal ? `journal ${isoDay()}` : p.title.toLowerCase());
const headingKey = (p: NoteLinePlanOut) => `${noteKey(p)}\n${(p.heading ?? "").toLowerCase()}`;
/** Notes and headings this window's own lines have made: finding one there now is no surprise. */
const notes = new Map<string, string>();
const headings = new Set<string>();

/** The preview `seen`, brought up to date with what our own earlier lines made since it was shown. */
export function since(seen: NoteLinePlanOut, now: NoteLinePlanOut): NoteLinePlanOut {
  const out = { ...seen };
  const made = notes.get(noteKey(seen));
  if (seen.new_note && !now.new_note && made) Object.assign(out, { new_note: false, note_id: made });
  if (seen.new_heading && !now.new_heading && headings.has(headingKey(seen))) out.new_heading = false;
  return out;
}

export const moved = (seen: NoteLinePlanOut, now: NoteLinePlanOut) => JSON.stringify(shownOf(since(seen, now))) !== JSON.stringify(shownOf(now));

// ---------------------------------------------------------------- refused lines
const refused = new Map<string, () => void>();
/** Closing the tab asks while this line waits. */
function holdRefused(text: string) {
  if (!refused.has(text)) refused.set(text, holdUnload());
}
/** It was sent, discarded or cleared. */
export function letGo(text: string) {
  refused.get(text)?.();
  refused.delete(text);
}

// ---------------------------------------------------------------- the queue
let waiting = 0;
export const linesWaiting = () => waiting;

export interface LineJob {
  qc: QueryClient;
  text: string;
  ask: NoteLineIn;
  /** The preview that was on screen for this target, when one was. */
  seen: NoteLinePlanOut | null;
  done: (added: AddedLineOut, plan: NoteLinePlanOut) => void;
  /** Put the text back into the box; false when the box is closed or holds something else. */
  takeBack: () => boolean;
  /** Open quick capture with the text again. */
  reopen: () => void;
}

export function sendLine(job: LineJob) {
  waiting++;
  void saveInTurn({
    lane: LANE,
    text: job.text,
    putBack: () => true, // done below, so that a refused line is also held
    save: async () => {
      try {
        // where it goes is asked in turn, after the lines before it: nothing is written that was not shown
        const now = await api.noteLinePlan(job.ask);
        if (now.status === "locked") void requestUnlock();
        if (now.status !== "ready") throw new Error(now.message || "Choose where the line goes.");
        if (job.seen && moved(job.seen, now)) throw new Error("Where the line goes has changed. Look at it, then press Enter again.");
        const added = await addNoteLine(job.qc, { ...job.ask, shown: shownOf(now) }, now);
        if (now.new_note) notes.set(noteKey(now), added.note.id);
        if (now.new_heading) headings.add(headingKey(now));
        letGo(job.text);
        waiting--;
        job.done(added, now);
        return true;
      } catch (e) {
        waiting--;
        refuse(job, e);
        return false;
      }
    },
  });
}

function refuse(job: LineJob, e: unknown) {
  failed.set(job.text, job.ask.key!);
  holdRefused(job.text);
  toast.error(errorText(e));
  if (job.takeBack()) return;
  toast.error(`Not added: “${job.text.slice(0, 200)}”`, {
    duration: Infinity,
    action: {
      label: "Open",
      onClick: () => {
        letGo(job.text);
        job.reopen();
      },
    },
    onDismiss: () => letGo(job.text),
  });
}

/** Undo waits its turn and for the editor's save; when it fails, the way to try again stays. */
export function undoLine(qc: QueryClient, added: AddedLineOut) {
  void saveInTurn({
    lane: LANE,
    text: added.line,
    putBack: () => true,
    save: async () => {
      try {
        const gone = await undoNoteLine(qc, added);
        toast.success(gone ? "Line taken out, and the note made for it is in the trash" : "Line taken out again");
        return true;
      } catch (e) {
        toast.error(`Not undone: ${errorText(e)}`, { duration: Infinity, closeButton: true, action: { label: "Undo again", onClick: () => undoLine(qc, added) } });
        return false;
      }
    },
  });
}
