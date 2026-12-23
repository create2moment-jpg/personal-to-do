/**
 * Lines sent from quick capture (B-127) are written one after the other, outside the box. A line that is refused stays
 * in sight (in the box, or in a message), and closing the tab asks while it waits. Until it is answered or thrown away
 * a line is also kept in this browser (captureKept, B-148), but only from the moment the server has said that its note is
 * not locked. Before that it is in memory only.
 */
import type { QueryClient } from "@tanstack/react-query";
import { createElement } from "react";
import { toast } from "sonner";
import type { AddedLineOut, NoteLineIn, NoteLinePlanOut, NoteLineShown } from "./api.gen";
import { api } from "./api";
import { forget, isKept, keep, type Kept } from "./captureKept";
import { errorText } from "./errors";
import { errorStatus } from "./fieldSaver";
import { requestUnlock } from "./lock";
import { addNoteLine, undoNoteLine } from "./noteLine";
import { randomId } from "./noteSaver";
import { holdUnload, saveInTurn } from "./saveInTurn";
import { isoDay } from "./util";

const LANE = "note-line";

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
/**
 * One text as it was sent: its words and its key. The key is this line's, not the words': sent again from where it
 * waits it is not written twice, while the same words typed anew are a new line.
 */
export type Line = Kept;
export const newLine = (text: string): Line => ({ text, key: randomId() });

const refused = new Map<string, () => void>();
/** Closing the tab asks while this line waits. */
export function holdRefused({ key }: Line) {
  if (!refused.has(key)) refused.set(key, holdUnload());
}
/** It was sent, discarded or cleared. */
export function letGo({ key }: Line) {
  forget(key);
  refused.get(key)?.();
  refused.delete(key);
}

/** The open quick capture box takes a line back; false while it holds something else. */
type Box = (line: Line) => boolean;
let box: Box | null = null;
export function openBox(takes: Box): () => void {
  box = takes;
  return () => void (box === takes && (box = null));
}
/** The line a box that is about to open is for. */
let handed: Line | null = null;
export function handedTo(text: string): Line | null {
  const line = handed?.text === text ? handed : null;
  if (line) handed = null;
  return line;
}

// ---------------------------------------------------------------- the queue
let waiting = 0;
export const linesWaiting = () => waiting;

export interface LineJob {
  qc: QueryClient;
  line: Line;
  ask: NoteLineIn;
  /** The preview that was on screen for this target, when one was. */
  seen: NoteLinePlanOut | null;
  done: (added: AddedLineOut, plan: NoteLinePlanOut) => void;
  /** Open quick capture with the text again. */
  reopen: () => void;
}

export function sendLine(job: LineJob) {
  waiting++;
  const { line } = job;
  void saveInTurn({
    lane: LANE,
    text: line.text,
    putBack: () => true, // done below, so that a refused line is also held
    save: async () => {
      let sent = false;
      try {
        // where it goes is asked in turn, after the lines before it: nothing is written that was not shown
        const now = await api.noteLinePlan(job.ask);
        if (now.status === "locked") void requestUnlock();
        if (now.locked) forget(line.key); // its words are not left in the browser
        if (now.status !== "ready") throw new Error(now.message || "Choose where the line goes.");
        if (!now.locked) keep(line);
        if (job.seen && moved(job.seen, now)) throw new Error("Where the line goes has changed. Look at it, then press Enter again.");
        const added = await addNoteLine(job.qc, { ...job.ask, key: line.key, shown: shownOf(now) }, now, () => (sent = true));
        if (now.new_note) notes.set(noteKey(now), added.note.id);
        if (now.new_heading) headings.add(headingKey(now));
        letGo(line);
        waiting--;
        job.done(added, now);
        return true;
      } catch (e) {
        waiting--;
        const status = errorStatus(e);
        if (status === 423) forget(line.key); // locked since it was asked about
        refuse(job, e, sent && (status === undefined || status >= 500));
        return false;
      }
    },
  });
}

/** `lost`: it was sent and no good answer came, so it may be in the note. */
function refuse(job: LineJob, e: unknown, lost: boolean) {
  const { line } = job;
  holdRefused(line);
  if (box?.(line)) {
    toast.error(lost ? "No answer came: it may have been added. Press Enter to send it again, it is not written twice from here." : errorText(e));
    return;
  }
  if (!lost) toast.error(errorText(e));
  const words = `“${line.text.slice(0, 200)}”`;
  offer(line, lost ? `It may have been added: ${words}` : `Not added: ${words}`, job.reopen);
}

/**
 * A message that stays until the text is opened in quick capture again. Only "Throw away" drops it: closing the message
 * (or swiping it off) puts it away, and what this browser keeps is offered again at the next start. A text that is kept
 * nowhere else (the lock) comes straight back.
 */
export function offer(line: Line, message: string, reopen: () => void, round = 0) {
  const words = line.text.length > 200;
  toast.error(message, {
    id: `capture-${line.key}-${round}`,
    duration: Infinity,
    closeButton: true,
    // all of it can be read before it is thrown away
    ...(words ? { description: createElement("div", { className: "offered-text" }, line.text) } : {}),
    cancel: { label: "Throw away", onClick: () => letGo(line) },
    action: {
      label: "Open",
      onClick: (event) => {
        if (box?.(line)) return;
        if (box) {
          event.preventDefault(); // the box holds other words: the message stays
          return void toast.info("Send or clear what is in quick capture first.");
        }
        handed = line;
        reopen();
      },
    },
    onDismiss: () => {
      if (isKept(line.key)) refused.get(line.key)?.(), refused.delete(line.key);
      else setTimeout(() => offer(line, message, reopen, round + 1));
    },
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
