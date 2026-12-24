/**
 * A marked-up picture that did not get into its note (people black things out): where the text holding it went must be
 * said, and stay said until closed. One record per picture, kept over a reload. It holds no picture, address, title or
 * word of a note: only the note's id, a fingerprint of the new picture's address, and the id of the copy.
 */
import { toast } from "sonner";
import { api } from "./api";
import { openNoteAction } from "./lineQueue";
import { onLockSignal } from "./lockSignal";
import { allSavers, LEASE_MS, peekOutboxes, tabAlive, tabId } from "./noteSaver";
import { copyKey } from "./recoveryCopy";
import type { Note } from "./types";

interface Away {
  noteId: string;
  mark: string;
  /** The tab that marked it up: while it lives, the text is still in its hands. */
  tab: string;
  copy?: string;
}

const PREFIX = "ppos.marked-away.";
const fingerprint = (url: string) => copyKey("marked", url);
const keyOf = (noteId: string, mark: string) => `${PREFIX}${noteId}.${mark}`;
const holds = (body: string | undefined, mark: string) => (body?.match(/\/api\/notes\/files\/[^)\s"'<>]+/g) ?? []).some((u) => fingerprint(u) === mark);

function records(noteId?: string): [string, Away][] {
  const out: [string, Away][] = [];
  try {
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(PREFIX + (noteId ? `${noteId}.` : ""))) continue;
      out.push([key, JSON.parse(localStorage.getItem(key)!) as Away]);
    }
  } catch {
    /* storage blocked: said in this page only as far as the dialog said it */
  }
  return out;
}
function write(a: Away) {
  try {
    localStorage.setItem(keyOf(a.noteId, a.mark), JSON.stringify(a));
  } catch {
    /* as above */
  }
}

const shown = new Map<string, boolean>(); // toast id -> about a locked note
const hiding = new Set<string>();
function forget(key: string) {
  try {
    localStorage.removeItem(key);
  } catch {
    /* as above */
  }
  if (shown.delete(key)) toast.dismiss(key);
}

/** The note does not hold `url` yet. `from`: what it was marked up from; a message about one of those is out of date. */
export function markedPending(noteId: string, url: string, from: string[]): void {
  for (const old of from) forget(keyOf(noteId, fingerprint(old)));
  write({ noteId, mark: fingerprint(url), tab: tabId() });
}
/** The editor's text was saved as it is (with the picture, or without it because it was taken out): nothing to say. */
export function markedSettled(noteId: string, url: string): void {
  const key = keyOf(noteId, fingerprint(url));
  if (!records(noteId).find(([k, a]) => k === key && a.copy)) forget(key);
}

/** Text of the note was stored as the note `copy`: say so when it holds a picture the note itself has not got. */
export function keptElsewhere(noteId: string, body: string | undefined, copy: string): void {
  const hit = records(noteId).filter(([, a]) => holds(body, a.mark));
  for (const [, a] of hit) write({ ...a, copy });
  if (hit.length) void tellMarked(noteId);
}

const readable = async (id: string): Promise<Note | null | undefined> => {
  try {
    const n = await api.note(id);
    return n.sealed ? undefined : n; // sealed: nothing is said until it is unlocked
  } catch (e) {
    return (e as { status?: number }).status === 404 ? null : undefined;
  }
};

/** Say what there is to say. Called when a copy is made, when the app starts and when the lock opens. */
export async function tellMarked(noteId?: string): Promise<void> {
  for (const [key, a] of records(noteId)) {
    if (shown.has(key)) continue;
    if (!a.copy) {
      // the text is still on its way: in this page, in this browser, or in another window
      const here = allSavers().some((s) => s.noteId === a.noteId && holds(s.unconfirmedBody, a.mark));
      if (here || peekOutboxes(a.noteId).some((e) => holds(e.entry.pending.body, a.mark))) continue;
      if (a.tab !== tabId() && tabAlive(a.tab)) {
        window.setTimeout(() => void tellMarked(a.noteId), LEASE_MS);
        continue;
      }
    }
    const note = await readable(a.noteId);
    if (note === undefined) continue;
    if (note && holds(note.body, a.mark)) {
      forget(key);
      continue;
    }
    const copy = a.copy ? await readable(a.copy) : null;
    if (copy === undefined || shown.has(key) || !records(a.noteId).some(([k]) => k === key)) continue;
    const words = copy
      ? `The picture you marked up is only in “${copy.title}”. The note still shows the unmarked one.`
      : "The picture you marked up did not get into the note. The note still shows the unmarked one.";
    const to = copy?.id ?? note?.id ?? null;
    hiding.delete(key);
    shown.set(key, !!(note?.locked || copy?.locked));
    const open = openNoteAction(to);
    toast.warning(words, {
      id: key,
      duration: Infinity,
      closeButton: true,
      action: open && { label: open.label, onClick: () => (forget(key), open.onClick()) },
      onDismiss: () => {
        if (!hiding.delete(key)) forget(key); // closed by the person
      },
    });
  }
}

// the lock closed: no title of a locked note stays on screen; said again once it is open
onLockSignal((s) => {
  if (s.type !== "lock-closed") return;
  for (const [key, locked] of shown) {
    if (!locked) continue;
    shown.delete(key);
    hiding.add(key);
    toast.dismiss(key);
  }
});
