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
import { onUnlocked, requestUnlock } from "./lock";
import { onLockSignal } from "./lockSignal";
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
/** The messages that show a text, or wait to show it again. */
interface Shown {
  line: Line;
  id: string;
  /** The words are on screen. */
  hide?: () => void;
  /** The words are hidden until the lock opens. */
  unlocked?: () => void;
}
const shown = new Map<string, Shown>();
/** Lines back in the box whose "no answer came" message may still be up. */
const unanswered = new Set<string>();
const unansweredId = (key: string) => `capture-unanswered-${key}`;
function forgetUnanswered(key: string) {
  if (unanswered.delete(key)) toast.dismiss(unansweredId(key));
}
function leave(key: string) {
  const s = shown.get(key);
  shown.delete(key);
  if (s) toast.dismiss(s.id);
}
/**
 * A text that is dealt with: "kept" (a locked copy now), "arrived" (in its note), or "discarded" (its kept copy was
 * thrown away from the Lock button). Every window hears it and drops what it shows of it; a window that misses it
 * learns it from the server's answer when it sends.
 */
export type Gone = "kept" | "arrived" | "discarded";
export const KEPT_TEXT = "A line typed for a locked note was kept as a locked copy";
export const ARRIVED_TEXT = "It was added after all";

/** How "Open" gets to a note: said by the app's shell. */
let toNote: ((id: string) => void) | null = null;
export const onOpenNote = (go: (id: string) => void) => void (toNote = go);
export const openNoteAction = (id: string | null) => (id ? { label: "Open", onClick: () => toNote?.(id) } : undefined);

/** Where a line went that was thought to wait: said once per line, and it stays until closed. */
export function tellGone(key: string, why: Gone, noteId: string | null) {
  if (why === "discarded") return;
  toast.info(why === "kept" ? KEPT_TEXT : ARRIVED_TEXT, { id: `capture-gone-${key}`, duration: Infinity, closeButton: true, action: openNoteAction(noteId) });
}
let channel: BroadcastChannel | null | undefined;
function open(): BroadcastChannel | null {
  if (channel !== undefined) return channel;
  try {
    channel = typeof BroadcastChannel === "undefined" ? null : new BroadcastChannel("ppos-lines");
    if (channel) channel.onmessage = (e: MessageEvent<{ key: string; why: Gone; noteId: string | null }>) => dropHere(e.data.key, e.data.why, e.data.noteId);
  } catch {
    channel = null;
  }
  return channel;
}
/** A window that showed something about the line also says where it went. */
function dropHere(key: string, why: Gone, noteId: string | null) {
  const showed = shown.has(key) || unanswered.has(key);
  leave(key);
  letGo({ key, text: "" });
  if (handed?.key === key) handed = null;
  if (boxDrops?.(key, why) || showed) tellGone(key, why, noteId);
}
export function lineGone({ key }: Line, why: Gone, noteId: string | null = null) {
  dropHere(key, why, noteId);
  try {
    open()?.postMessage({ key, why, noteId });
  } catch {
    /* see above */
  }
}
/** Notes that were locked while this page was open: their words leave the screen when the lock closes. */
const lockedNotes = new Set<string>();
export const lockedSince = (noteId: string | null | undefined) => !!noteId && lockedNotes.has(noteId);

const hideMessages = () => {
  for (const m of [...shown.values()]) if (m.line.secret || lockedSince(m.line.note_id)) m.hide?.();
};
/**
 * The two signals come in any order: a lock that closed may be heard before the note that was locked, and a line can come
 * back after both. So the server is asked whether the lock is closed now; when it closes later, that is heard.
 */
function hideWhenClosed() {
  if (!box && !shown.size) return;
  void api.lockStatus().then(
    (s) => {
      if (s.unlocked) return;
      hideMessages();
      boxHides?.();
    },
    () => undefined, // no server: as before
  );
}

let listening = false;
function listen() {
  if (listening) return;
  listening = true;
  open();
  onLockSignal((s) => {
    if (s.type === "item-locked" && s.kind === "note") {
      lockedNotes.add(s.id);
      for (const m of shown.values()) if (m.line.note_id === s.id) m.line.secret = true;
      hideWhenClosed();
    } else if (s.type === "lock-closed") hideMessages();
  });
  onUnlocked(() => [...shown.values()].forEach((m) => m.unlocked?.()));
}

/**
 * Words of a locked note are off the screen: a message says only that a line waits. After unlocking `then` shows or
 * saves them.
 */
export function hidden(line: Line, then: () => void | Promise<void>, round = 0) {
  listen();
  leave(line.key);
  forgetUnanswered(line.key); // the box it spoke of is empty now
  const id = `capture-hidden-${line.key}-${round}`;
  let done = false;
  const open = () => {
    if (done) return;
    done = true;
    leave(line.key);
    void (async () => then())().catch(() => hidden(line, then, round + 1));
  };
  shown.set(line.key, { line, id, unlocked: open });
  toast.error("A line for a locked note is waiting", {
    id,
    duration: Infinity,
    closeButton: true,
    action: {
      label: "Unlock",
      onClick: (event) => {
        event.preventDefault();
        void requestUnlock().then((ok) => ok && open());
      },
    },
    onDismiss: () => {
      if (!done && shown.get(line.key)?.id === id) setTimeout(() => hidden(line, then, round + 1));
    },
  });
}

/** It was sent, discarded or cleared. */
export function letGo({ key }: Line) {
  forgetUnanswered(key);
  forget(key);
  refused.get(key)?.();
  refused.delete(key);
}

/** The open quick capture box takes a line back; false while it holds something else. */
type Box = (line: Line) => boolean;
let box: Box | null = null;
/** `drops` says whether the box held that line. */
type Drops = (key: string, why: Gone) => boolean;
let boxDrops: Drops | null = null;
let boxHides: (() => void) | null = null;
/** `hides`: words for a locked note leave the box. */
export function openBox(takes: Box, drops: Drops, hides: () => void): () => void {
  listen();
  box = takes;
  boxDrops = drops;
  boxHides = hides;
  return () => void (box === takes && (box = boxDrops = boxHides = null));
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
  listen();
  if (job.seen?.note_id) Object.assign(line, { note: true, note_id: job.seen.note_id });
  void saveInTurn({
    lane: LANE,
    text: line.text,
    putBack: () => true, // done below, so that a refused line is also held
    save: async () => {
      let sent = false;
      try {
        // where it goes is asked in turn, after the lines before it: nothing is written that was not shown
        const now = await api.noteLinePlan(job.ask);
        // sent before and put away meanwhile (this window may have missed hearing it): the answer needs no open lock
        if (now.locked) {
          const put = await api.noteLinePutAway({ key: line.key, text: line.text, note_id: null });
          if (put.state === "kept") return kept(line, put.note_id);
        }
        if (now.status === "locked") void requestUnlock();
        if (now.locked) forget(line.key); // its words are not left in the browser
        if (now.locked) line.secret = true;
        if (now.status !== "ready") throw new Error(now.message || "Choose where the line goes.");
        if (!now.locked) keep(Object.assign(line, { note: true, note_id: now.note_id }));
        if (job.seen && moved(job.seen, now)) throw new Error("Where the line goes has changed. Look at it, then press Enter again.");
        const added = await addNoteLine(job.qc, { ...job.ask, key: line.key, shown: shownOf(now) }, now, () => (sent = true));
        if (now.new_note) notes.set(noteKey(now), added.note.id);
        if (now.new_heading) headings.add(headingKey(now));
        letGo(line);
        waiting--;
        job.done(added, now);
        return true;
      } catch (e) {
        if ((e as { code?: string }).code === "KeptAsCopyError") {
          // which copy it is; the message goes out also when that cannot be asked
          const put = await api.noteLinePutAway({ key: line.key, text: line.text, note_id: null }).catch(() => null);
          return kept(line, put?.note_id ?? null);
        }
        waiting--;
        const status = errorStatus(e);
        if (status === 423) {
          line.secret = true;
          forget(line.key); // locked since it was asked about
        }
        refuse(job, e, sent && (status === undefined || status >= 500));
        return false;
      }
    },
  });
}

function kept(line: Line, copyId: string | null): true {
  waiting--;
  lineGone(line, "kept", copyId);
  tellGone(line.key, "kept", copyId);
  return true;
}

/** `lost`: it was sent and no good answer came, so it may be in the note. */
function refuse(job: LineJob, e: unknown, lost: boolean) {
  const { line } = job;
  holdRefused(line);
  if (line.secret || lockedSince(line.note_id)) setTimeout(hideWhenClosed); // locked while it was on its way
  if (box?.(line)) {
    if (!lost) return void toast.error(errorText(e));
    unanswered.add(line.key);
    toast.error("No answer came: it may have been added. Press Enter to send it again, it is not written twice from here.", { id: unansweredId(line.key) });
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
  listen();
  leave(line.key);
  const id = `capture-${line.key}-${round}`;
  shown.set(line.key, {
    line,
    id,
    hide: () =>
      hidden(line, () => {
        if (!box?.(line)) offer(line, message, reopen, round + 1);
      }),
  });
  toast.error(message, {
    id,
    duration: Infinity,
    closeButton: true,
    // all of it can be read before it is thrown away
    ...(words ? { description: createElement("div", { className: "offered-text" }, line.text) } : {}),
    cancel: { label: "Throw away", onClick: () => (shown.delete(line.key), letGo(line)) },
    action: {
      label: "Open",
      onClick: (event) => {
        if (box?.(line)) return void shown.delete(line.key);
        if (box) {
          event.preventDefault(); // the box holds other words: the message stays
          return void toast.info("Send or clear what is in quick capture first.");
        }
        handed = line;
        shown.delete(line.key);
        reopen();
      },
    },
    onDismiss: () => {
      if (shown.get(line.key)?.id !== id) return; // taken away by us, not by the person
      shown.delete(line.key);
      if (isKept(line.key)) refused.get(line.key)?.(), refused.delete(line.key);
      else setTimeout(() => offer(line, message, reopen, round + 1));
    },
  });
}

let undos = 0;

/**
 * Undo waits its turn, for the editor's save and for the server. The pressed message is gone with the click, so one is
 * there at once and becomes the answer; it cannot be closed meanwhile. When it fails, the way to try again stays.
 */
export function undoLine(qc: QueryClient, added: AddedLineOut) {
  const id = `undo-line-${(undos += 1)}`;
  // no duration here: the toaster keeps the first one, and the answer would never close
  toast.loading("Taking the line out…", { id, dismissible: false, closeButton: false });
  const answered = { id, dismissible: true, closeButton: true };
  void saveInTurn({
    lane: LANE,
    text: added.line,
    putBack: () => true,
    save: async () => {
      let sent = false;
      try {
        const gone = await undoNoteLine(qc, added, () => (sent = true));
        toast.success(gone ? "Line taken out, and the note made for it is in the trash" : "Line taken out again", answered);
        return true;
      } catch (e) {
        const status = errorStatus(e);
        // sent and no good answer: it may be out already, so this must not say that it is not
        if (sent && (status === undefined || status >= 500))
          toast.error("No answer came: the line may have been taken out. Look at the note.", { ...answered, duration: Infinity, action: openNoteAction(added.note.id) });
        else toast.error(`Not undone: ${errorText(e)}`, { ...answered, duration: Infinity, action: { label: "Undo again", onClick: () => undoLine(qc, added) } });
        return false;
      }
    },
  });
}
