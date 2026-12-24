/**
 * The one controller of speaking for the whole app (B-141, B-178): what is being said, or was said and is not in a text
 * yet. It belongs to a place (a note, a pad, quick capture, the Draw box of a board, any text field), not to the screen
 * that shows it: leaving that place stops the recording and keeps the words
 * for it. They are offered there again, a message says so, and the browser asks before the page is closed.
 *
 * In memory only, never in the browser's storage: the words can belong to a locked note. For the same reason the
 * message never shows them.
 */
import { toast } from "sonner";
import { api, ApiError } from "../api";
import { errorText } from "../errors";
import { ensureUnlocked } from "../lock";
import { onLockSignal } from "../lockSignal";
import { wasLockedNote } from "../noteSaver";
import { keyLabel } from "../keymap";
import { loadMisc } from "../miscPrefs";
import { MAX_SECONDS, MIN_SECONDS, toWav } from "../speaking";
import { askBeforeLosing, registerUnsaved } from "../unsaved";

export type Phase = { at: "starting" } | { at: "recording"; seconds: number } | { at: "working" } | { at: "proposal"; text: string } | { at: "failed"; why: string };

/** The place the words are for. */
export interface Place {
  key: string;
  /** The note or board: the server refuses the words when its lock is closed. */
  noteId?: string;
  boardId?: string;
  /** More notes or boards open with a field that is none's own: one of them being locked counts too. */
  others?: string[];
  locked?: boolean;
  /** Go there again. */
  show?: () => void;
  /** Is it not there any more? (A note or board is asked for by its id.) */
  gone?: () => boolean;
  /** A text field without a note or board of its own: the words for it are apart once it is gone. */
  field?: boolean;
}

/** How a place takes words while it is on screen. */
export interface VoiceTarget {
  place: Place;
  /** Put the words where the cursor is, as typing would. False: it could not, keep them. */
  insert: (text: string) => boolean;
  /** Where the cursor is now, to see whether it moved since the recording began. null: the field is not there. */
  caret?: () => string | null;
  /** The focused element is this place's own text. */
  owns?: (el: Element) => boolean;
  /** The part of the page that belongs to this place: the key and the microphone are for it while the focus is inside. */
  scope?: () => Element | null;
}

export interface Spoken {
  place: Place;
  phase: Phase;
  /** The screen that shows it now; null: the place was left. */
  owner: symbol | null;
  /** The place was left and opened again since. */
  back: boolean;
  held: boolean;
  abort: AbortController;
  releasedEarly?: boolean;
  shut?: boolean;
  /** The note, board or pad was deleted: the words are read in a box of their own (components/SpokenLeft.tsx). */
  gone?: boolean;
  from: number;
  timer?: ReturnType<typeof setInterval>;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  /** Kept until there are words, to try again. */
  sound?: Blob;
  /** Where the cursor was when the recording began. */
  caret?: string | null;
  /** The words did not go in by themselves although asked to: the cursor is elsewhere now. */
  moved?: boolean;
}

const all = new Map<string, Spoken>();
const listeners = new Set<() => void>();
let changes = 0;
const changed = () => {
  changes++;
  listeners.forEach((f) => f());
};
export const spokenChanges = () => changes;
export const onSpoken = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
export const spokenFor = (key: string) => all.get(key);
/** Everything said and not yet put anywhere. */
export const sessions = () => [...all.values()];

const targets = new Map<symbol, VoiceTarget>();
export function register(owner: symbol, target: VoiceTarget) {
  targets.set(owner, target);
  changed();
  return () => {
    targets.delete(owner);
    changed();
  };
}
export const targetOf = (owner: symbol | null) => (owner ? targets.get(owner) : undefined);
/** The place for the focused element: the one it is the text of, else the one whose part of the page it is in. */
export function targetAt(el: Element, typing: boolean): [symbol, VoiceTarget] | undefined {
  const all = [...targets];
  return all.find(([, t]) => t.owns?.(el)) ?? (typing ? undefined : all.find(([, t]) => t.scope?.()?.contains(el)));
}

/** What the live region says: the state, never the words. */
let announced = "";
export const announcement = () => announced;
export function announce(text: string) {
  announced = text;
  changed();
}

/** Recording for a place that is only being opened (quick capture): it is taken over without counting as left. */
export const PENDING = Symbol("pending");

const here = (s: Spoken) => all.get(s.place.key) === s;
export const spokenOf = (owner: symbol) => [...all.values()].find((s) => s.owner === owner);
const anything = () => [...all.values()].some((s) => s.phase.at !== "starting");
askBeforeLosing(anything);
registerUnsaved(anything);

const LATER = 3000;
/** A new message each time: one with the id of a message that is just going away would go with it. */
const messages = new WeakMap<Spoken, string>();
let said = 0;
const hush = (s: Spoken) => {
  const id = messages.get(s);
  if (id) toast.dismiss(id);
  messages.delete(s);
};
/** The place was left: say that the words are kept, and where. */
function say(s: Spoken) {
  if (s.owner || !here(s) || s.phase.at === "starting") return;
  const id = messages.get(s) ?? `spoken-${++said}`;
  messages.set(s, id);
  toast.info("What you said is not in the text yet", {
    id,
    duration: Infinity,
    description: `${s.gone ? "What it was for was deleted. " : ""}${s.phase.at === "failed" ? `It was not turned into words: ${s.phase.why}` : s.phase.at === "proposal" ? "" : "It is being turned into words."} It is kept until this page is closed.`.trim(),
    action: { label: "Show", onClick: () => void show(s) },
    cancel: { label: "Discard", onClick: () => drop(s) },
  });
}

/** Who has the words while they are read apart from their place. */
export const APART = Symbol("apart");
async function show(s: Spoken) {
  try {
    if (await isGone(s)) {
      if (s.place.locked && !(await ensureUnlocked())) return say(s);
      if (s.owner || !here(s)) return;
      const other = spokenOf(APART);
      if (other) leave(other.place.key, APART);
      s.owner = APART;
      s.shut = false;
      hush(s);
      return changed();
    }
  } catch {
    /* the server does not answer: the place says so */
  }
  s.place.show?.();
  setTimeout(() => say(s), LATER); // not shown there after all: then it is not forgotten either
}

/** Was the note, board or pad deleted? Then also: was it locked? */
async function isGone(s: Spoken): Promise<boolean> {
  const { noteId, boardId, gone } = s.place;
  if (gone) return gone();
  if (!noteId && !boardId) return false;
  try {
    await (noteId ? api.note(noteId) : api.boardRevision(boardId!));
    s.gone = false;
    return false;
  } catch (e) {
    if (!(e instanceof ApiError && e.status === 404)) throw e;
  }
  const trash = noteId ? (await api.deletedNotes({ ids: [noteId] })).items : (await api.deletedBoards()).filter((b) => b.id === boardId);
  if (trash.some((t) => t.locked) || (noteId && wasLockedNote(noteId))) s.place = { ...s.place, locked: true };
  s.gone = true;
  return true;
}

/** The words, and where they are for. A deleted note or board cannot say whether its lock is closed: that is asked here. */
async function words(s: Spoken, sound: Blob): Promise<string> {
  s.abort = new AbortController();
  const { signal } = s.abort;
  if (!s.gone) {
    try {
      return (await api.speechText(sound, { noteId: s.place.noteId, boardId: s.place.boardId }, signal)).text;
    } catch (e) {
      if (!(e instanceof ApiError && e.status === 404 && (await isGone(s)))) throw e;
    }
  }
  if (s.place.locked && !(await api.lockStatus()).unlocked) throw new Error(CLOSED);
  if (s.shut) throw new Error(CLOSED);
  return (await api.speechText(sound, {}, signal)).text;
}
const CLOSED = "the lock was closed.";
const holdText = () => `Hold ${keyLabel("app.speak") || "the key"} while you speak`;

function set(s: Spoken, phase: Phase) {
  s.phase = phase;
  changed();
  say(s);
}

const quiet = (s: Spoken) => {
  clearInterval(s.timer);
  s.stream?.getTracks().forEach((t) => t.stop()); // the browser's recording light goes out
};

/** Thrown away by the person, or put in. */
export function drop(s: Spoken) {
  if (!here(s)) return;
  all.delete(s.place.key);
  s.abort.abort();
  if (s.recorder?.state === "recording") s.recorder.stop();
  quiet(s);
  hush(s);
  changed();
}

/** The recording ends and is turned into words. */
export function stop(s: Spoken) {
  if (!s.recorder) s.releasedEarly = true;
  else if (s.recorder.state === "recording") s.recorder.stop();
}

export const change = (s: Spoken, text: string) => set(s, { at: "proposal", text });

/** From the sound to the words; again when it did not work. */
export async function make(s: Spoken, recorded?: Blob) {
  set(s, { at: "working" });
  try {
    s.sound = recorded ?? s.sound;
    if (!s.sound) throw new Error("there is no recording");
    if (s.sound.type !== "audio/wav") s.sound = await toWav(s.sound);
    if (!here(s)) return;
    if (s.shut) return set(s, { at: "failed", why: CLOSED });
    const text = await words(s, s.sound);
    if (!here(s)) return;
    if (!text) {
      drop(s);
      toast("No words were heard");
      return;
    }
    s.sound = undefined;
    if (!deliver(s, text)) set(s, { at: "proposal", text });
  } catch (e) {
    if (here(s)) set(s, { at: "failed", why: s.shut ? CLOSED : errorText(e) });
  }
}
/** "Insert at once": only where the recording began, on screen, with the cursor where it was. */
function deliver(s: Spoken, text: string): boolean {
  if (loadMisc().voiceShowFirst) return false;
  const t = targetOf(s.owner);
  if (!t || s.back || s.shut || s.gone || t.place.key !== s.place.key) return false;
  // no cursor noted at the start: the place was only being opened
  if (s.caret !== undefined && t.caret && t.caret() !== s.caret) {
    s.moved = true;
    return false;
  }
  if (!t.insert(text.trim())) return false;
  drop(s);
  announce("The words are in. Undo takes them back.");
  return true;
}
export function again(s: Spoken) {
  s.shut = false;
  return make(s);
}

function finish(s: Spoken, chunks: Blob[]) {
  quiet(s);
  if (!here(s)) return; // dropped
  if ((performance.now() - s.from) / 1000 < MIN_SECONDS) {
    const left = !s.owner;
    drop(s);
    if (s.held && !left) toast(holdText());
    else toast("Nothing was recorded", { description: "It was ended at once, before a word could be heard." });
    return;
  }
  void make(s, new Blob(chunks, { type: s.recorder!.mimeType }));
}

export async function start(place: Place, owner: symbol, held: boolean) {
  // one recording at a time, wherever it was asked for; and one text for a place
  const waiting = all.get(place.key);
  if (waiting && waiting.owner !== owner && waiting.phase.at !== "starting" && waiting.phase.at !== "recording") {
    toast("What you said before is not in the text yet", { id: "spoken-first", description: "It is open in the other pane. Insert or discard it there first." });
    return;
  }
  if (waiting?.owner === owner) return; // it is on screen right here
  if (otherRecording() || [...all.values()].some((s) => s.phase.at === "starting" || s.phase.at === "recording")) {
    toast("A recording is running already", { id: "spoken-first" });
    return;
  }
  if (!navigator.mediaDevices?.getUserMedia) {
    refusal("The browser gives no microphone here. It does on this computer's own address (127.0.0.1) and over https.");
    return;
  }
  const s: Spoken = { place, owner, held, back: false, abort: new AbortController(), from: 0, phase: { at: "starting" }, caret: targetOf(owner)?.caret?.() };
  all.set(place.key, s);
  changed();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!here(s)) return stream.getTracks().forEach((t) => t.stop());
    s.stream = stream;
    if (s.releasedEarly) {
      drop(s);
      toast(holdText());
      return;
    }
    const chunks: Blob[] = [];
    s.recorder = new MediaRecorder(stream);
    s.recorder.ondataavailable = (e) => void chunks.push(e.data);
    s.recorder.onstop = () => finish(s, chunks);
    s.recorder.start();
    s.from = performance.now();
    set(s, { at: "recording", seconds: 0 });
    s.timer = setInterval(() => {
      const seconds = Math.floor((performance.now() - s.from) / 1000);
      if (seconds >= MAX_SECONDS) stop(s);
      else set(s, { at: "recording", seconds });
    }, 250);
  } catch (e) {
    if (!here(s)) return;
    drop(s);
    microphoneRefusal(e);
  }
}

/** One plain sentence and the way to Settings. */
export function refusal(sentence: string) {
  announce(sentence);
  toast.error(sentence, { id: "voice-refused", action: { label: "Settings", onClick: () => void (window.location.hash = "#/settings/notes") } });
}

/** One recording at a time, also with the voice note (lib/voice/note.ts). */
let otherRecording = () => false;
export const onRecordingAsked = (check: () => boolean) => void (otherRecording = check);

export function microphoneRefusal(e: unknown) {
  const name = e instanceof Error ? e.name : "";
  refusal(
    name === "NotAllowedError" || name === "SecurityError"
      ? "The browser was not allowed to use the microphone: allow it for this page in the address bar."
      : name === "NotFoundError" || name === "OverconstrainedError"
        ? "No microphone was found on this computer."
        : `The microphone could not be used: ${errorText(e)}`,
  );
}

/** A screen that shows the place takes what waits for it. True: there was something. */
export function claim(place: Place, owner: symbol): boolean {
  const s = all.get(place.key);
  if (!s || (s.owner && s.owner !== PENDING)) return false;
  if (!s.owner) s.back = true;
  s.owner = owner;
  s.place = place;
  hush(s);
  changed();
  return true;
}

/** The screen goes away, or shows another place. */
export function leave(key: string, owner: symbol) {
  const s = all.get(key);
  if (s?.owner !== owner) return;
  if (s.phase.at === "starting") return drop(s); // nothing was said yet
  s.owner = null;
  stop(s);
  changed();
  setTimeout(() => say(s)); // not when the same place is on screen again at once
}

onLockSignal((signal) => {
  for (const s of [...all.values()]) {
    if (signal.type === "item-locked") {
      if (signal.id === (signal.kind === "note" ? s.place.noteId : s.place.boardId) || s.place.others?.includes(signal.id)) s.place = { ...s.place, locked: true };
    } else if (s.place.locked) {
      s.shut = true; // the server would refuse the sound now; it waits for the lock
      if (s.phase.at === "starting") drop(s);
      else stop(s);
      if (s.gone && s.phase.at === "working") s.abort.abort(); // the server does not know that these words are locked
      if (s.owner === APART) leave(s.place.key, APART);
    }
  }
  if (signal.type === "lock-closed") changed(); // what is on screen goes now, not when the lock is read again
});
