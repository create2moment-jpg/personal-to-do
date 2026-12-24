/**
 * Copies of a locked note's text are locked too: one helper for every place that keeps typed text as a new note, plus
 * what has to happen to browser copies when a note is locked or the lock is opened.
 */
import { toast } from "sonner";
import { api, type PutAway } from "./api";
import { keptLines, type Kept as Line } from "./captureKept";
import { lineGone, tellGone } from "./lineQueue";
import { requestUnlock } from "./lock";
import { onLockSignal } from "./lockSignal";
import { askOlder } from "./askOlder";
import { keptElsewhere } from "./markedAway";
import { planRecovery } from "./noteRecover";
import { allSavers, type Changes, claimOutboxes, isSecretNote, peekOutboxes, setSecretNote, wasLockedNote } from "./noteSaver";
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
  const create = async (d: NewCopy) => {
    const copy = await api.createNote({ ...d, copy_of: sourceId }); // a copy of a dialogue's page is one too
    keptElsewhere(sourceId, d.body, copy.id); // a marked-up picture that only the copy holds is said so
    return copy;
  };
  if (!locked) return create(data);
  if (opts.ask && !(await api.lockStatus()).unlocked && !(await requestUnlock("Unlock to keep this text as a locked note."))) {
    throw new Error("The lock is closed. Your text is kept here — unlock and try again.");
  }
  return create({ ...data, locked: true });
}

/**
 * Before a note is locked: what closed tabs left readable in this browser is put back first. False when something is still
 * kept after a moment (another window is typing, or saving fails): the caller must not lock then.
 */
export async function readableCopiesGone(id: string, recover: () => void, ms = 6000): Promise<boolean> {
  const until = Date.now() + ms;
  let waiting: string | number | undefined;
  try {
    for (;;) {
      recover();
      if (!peekOutboxes(id).length) return true;
      if (Date.now() > until) return false;
      // seconds with nothing on screen would read as a click that did nothing
      waiting ??= toast.loading("Waiting for text typed earlier to be saved", { description: "It may be in another window with this note. The note is locked after that." });
      await new Promise((r) => setTimeout(r, 250));
    }
  } finally {
    if (waiting !== undefined) toast.dismiss(waiting);
  }
}

/** The note a kept line is for; one that was still to be made is asked for by name. */
export const noteOfLine = async (line: Line): Promise<string | null> => line.note_id ?? (await api.noteLinePlan({ text: line.text })).note_id;

/**
 * A kept line of a locked note (or one about to be locked) must not stay readable in the browser. The server says it
 * arrived, or (with a note) makes a locked copy of it and uses up its key; only then is it forgotten here. Without a
 * note it only asks: that is done first, as a note can be renamed, and a journal is a new one each day.
 * Where the line went is said, unless `quiet`: the caller says it itself.
 */
export async function putLineAway(line: Line, noteId: string | null, quiet = false): Promise<PutAway> {
  const put = await api.noteLinePutAway({ key: line.key, text: line.text, note_id: noteId });
  if (put.state !== "waiting") {
    lineGone(line, put.state, put.note_id);
    if (!quiet) tellGone(line.key, put.state, put.note_id);
  }
  return put;
}

/** The locked copies made of kept lines: the line's key and the new note. */
export type LineCopy = { key: string; id: string };
/**
 * Before a note is locked: its kept lines are put away. Not `ok`: a line could not be put away, and the caller must not
 * lock. The copies made until then are there all the same, for the caller to name.
 */
export async function keptLinesGone(noteId: string): Promise<{ ok: boolean; copies: LineCopy[] }> {
  const copies: LineCopy[] = [];
  try {
    for (const line of keptLines()) {
      if ((await putLineAway(line, null)).state !== "waiting" || (await noteOfLine(line)) !== noteId) continue;
      const put = await putLineAway(line, noteId, true);
      if (put.state === "arrived") tellGone(line.key, "arrived", put.note_id);
      else if (put.note_id) copies.push({ key: line.key, id: put.note_id });
    }
    return { ok: true, copies };
  } catch {
    return { ok: false, copies };
  }
}

/** Locked, in the trash too. */
export const lineNoteLocked = async (noteId: string, locked: string[]) => locked.includes(noteId) || (await noteIsLocked(noteId));

/** The lock is open: kept lines of locked notes are put away. */
export async function putLockedLinesAway(): Promise<void> {
  const lines = keptLines();
  if (!lines.length) return;
  const locked = (await api.lockStatus()).locked_notes ?? [];
  for (const line of lines) {
    try {
      if ((await putLineAway(line, null)).state !== "waiting") continue;
      const id = await noteOfLine(line);
      if (id && (await lineNoteLocked(id, locked))) await putLineAway(line, id);
    } catch {
      /* still there for the next time */
    }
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

export type Kept = { key: string; pending: Changes };

/** The entries under these keys as they are now: what gets shown, and so what may be discarded. */
export function keptEntries(keys: string[]): Kept[] {
  const out: Kept[] = [];
  for (const key of keys) {
    try {
      const raw = localStorage.getItem(key);
      const pending = raw ? (JSON.parse(raw) as { pending?: Changes }).pending : undefined;
      if (pending) out.push({ key, pending });
    } catch {
      /* unreadable or blocked: not shown, so not discarded */
    }
  }
  return out;
}

/** Text as a message may quote it: a picture or file is named, its address is not shown. */
export const quotable = (text: string) =>
  text
    .replace(/<img\b[^>]*>/gi, "(picture)")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "(picture)")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\/api\/notes\/files\/[^\s)"']+/g, "(file)");

const SHOWN_LINES = 3;
function describeKept({ title, tags, kind, body }: Changes): string {
  const parts: string[] = [];
  if (title !== undefined) parts.push(`title “${title}”`);
  if (tags !== undefined) parts.push(tags.length ? `tags ${tags.join(", ")}` : "no tags");
  if (kind !== undefined) parts.push(`type ${kind}`);
  const lines = quotable(body ?? "").split("\n").filter((l) => l.trim());
  if (lines.length) {
    const head = lines.slice(0, SHOWN_LINES).join(" / ");
    const more = lines.length - SHOWN_LINES;
    const rest = more > 0 ? ` … and ${more} more line${more === 1 ? "" : "s"}` : "";
    parts.push(`“${head.length > 160 ? `${head.slice(0, 160)}…` : head}${rest}”`);
  }
  return parts.join(", ");
}

/** What kept entries hold (title, tags, first lines), to show before the person discards them. */
export function firstLines(kept: Kept[]): string {
  return [...new Set(kept.map((k) => describeKept(k.pending)).filter(Boolean))].join("; ");
}

/** Discard what was shown: an entry that changed in any way since then is left alone. A copy still being made from it stops. */
export function discardSeen(kept: Kept[]) {
  for (const k of kept) {
    const now = keptEntries([k.key])[0];
    if (!now || JSON.stringify(now.pending) !== JSON.stringify(k.pending)) continue;
    try {
      localStorage.removeItem(k.key);
    } catch {
      /* storage blocked: left alone */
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
    await putLockedLinesAway().catch(() => undefined);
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
      const copied = new Set<string>(); // two pages that left the same text make one copy
      for (const r of claimOutboxes(id, { ownIsLeftover: true })) {
        try {
          const plan = planRecovery(r.entry, note, false);
          if (plan.kind === "queue") {
            note = await api.updateNote(id, { ...(plan.changes as Partial<Note>), base_rev: note.rev });
            changed(id);
          }
          else if (plan.kind === "copy" && !copied.has(plan.body)) {
            await createNoteCopy(id, { title: note.title, copy_label: "unsaved copy", body: plan.body, client_key: copyKey(`recover:${r.key}`, plan.body) });
            copied.add(plan.body);
          }
          if (plan.ask) askOlder(r, id, note, plan.ask, { read: () => api.note(id), save: (c, rev) => api.updateNote(id, { ...(c as Partial<Note>), base_rev: rev }).then(() => changed(id)) });
          else r.done();
        } catch {
          r.release(); // still there for the next time
        }
      }
    }
  } finally {
    running = false;
  }
}
