/**
 * What is being said, or was said and is not in a text yet (B-141). It belongs to a place (a note, a pad, quick capture,
 * the Draw box of a board), not to the screen that shows it: leaving that place stops the recording and keeps the words
 * for it. They are offered there again, a message says so, and the browser asks before the page is closed.
 *
 * In memory only, never in the browser's storage: the words can belong to a locked note. For the same reason the
 * message never shows them.
 */
import { toast } from "sonner";
import { api } from "./api";
import { errorText } from "./errors";
import { onLockSignal } from "./lockSignal";
import { HOLD_KEYS, MAX_SECONDS, MIN_SECONDS, toWav } from "./speaking";
import { askBeforeLosing, registerUnsaved } from "./unsaved";

export type Phase = { at: "starting" } | { at: "recording"; seconds: number } | { at: "working" } | { at: "proposal"; text: string } | { at: "failed"; why: string };

/** The place the words are for. */
export interface Place {
  key: string;
  /** The note or board: the server refuses the words when its lock is closed. */
  noteId?: string;
  boardId?: string;
  locked?: boolean;
  /** Go there again. */
  show?: () => void;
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
  from: number;
  timer?: ReturnType<typeof setInterval>;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  /** Kept until there are words, to try again. */
  sound?: Blob;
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

const here = (s: Spoken) => all.get(s.place.key) === s;
const anything = () => [...all.values()].some((s) => s.phase.at !== "starting");
askBeforeLosing(anything);
registerUnsaved(anything);

const LATER = 3000;
const toastId = (s: Spoken) => `spoken-${s.place.key}`;
/** The place was left: say that the words are kept, and where. */
function say(s: Spoken) {
  if (s.owner || !here(s) || s.phase.at === "starting") return;
  const { show } = s.place;
  toast.info("What you said is not in the text yet", {
    id: toastId(s),
    duration: Infinity,
    description: `${s.phase.at === "failed" ? `It was not turned into words: ${s.phase.why}` : s.phase.at === "proposal" ? "" : "It is being turned into words."} It is kept until this page is closed.`.trim(),
    action: show && {
      label: "Show",
      onClick: () => {
        show();
        setTimeout(() => say(s), LATER); // the place may be gone: then it is not forgotten either
      },
    },
    cancel: { label: "Discard", onClick: () => drop(s) },
  });
}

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
  toast.dismiss(toastId(s));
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
    if (s.shut) return set(s, { at: "failed", why: "the lock was closed." });
    const { text } = await api.speechText(s.sound, { noteId: s.place.noteId, boardId: s.place.boardId }, s.abort.signal);
    if (!here(s)) return;
    if (!text) {
      drop(s);
      toast("No words were heard");
      return;
    }
    s.sound = undefined;
    set(s, { at: "proposal", text });
  } catch (e) {
    if (here(s)) set(s, { at: "failed", why: errorText(e) });
  }
}
export function again(s: Spoken) {
  s.shut = false;
  return make(s);
}

function finish(s: Spoken, chunks: Blob[]) {
  quiet(s);
  if (!here(s)) return; // dropped
  if ((performance.now() - s.from) / 1000 < MIN_SECONDS) {
    drop(s);
    toast(`Hold ${HOLD_KEYS} while you speak`);
    return;
  }
  void make(s, new Blob(chunks, { type: s.recorder!.mimeType }));
}

export async function start(place: Place, owner: symbol, held: boolean) {
  // one recording at a time, wherever it was asked for; and one text for a place
  if (all.has(place.key) || [...all.values()].some((s) => s.phase.at === "starting" || s.phase.at === "recording")) return;
  if (!navigator.mediaDevices?.getUserMedia) {
    toast.error("The browser gives no microphone here", { description: "It does on this computer's own address (127.0.0.1) and over https." });
    return;
  }
  const s: Spoken = { place, owner, held, back: false, abort: new AbortController(), from: 0, phase: { at: "starting" } };
  all.set(place.key, s);
  changed();
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!here(s)) return stream.getTracks().forEach((t) => t.stop());
    s.stream = stream;
    if (s.releasedEarly) {
      drop(s);
      toast(`Hold ${HOLD_KEYS} while you speak`);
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
    toast.error("The microphone could not be used", { description: errorText(e) });
  }
}

/** A screen that shows the place takes what waits for it. True: there was something. */
export function claim(place: Place, owner: symbol): boolean {
  const s = all.get(place.key);
  if (!s || s.owner) return false;
  s.owner = owner;
  s.back = true;
  s.place = place;
  toast.dismiss(toastId(s));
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
      if (signal.id === (signal.kind === "note" ? s.place.noteId : s.place.boardId)) s.place = { ...s.place, locked: true };
    } else if (s.place.locked) {
      s.shut = true; // the server would refuse the sound now; it waits for the lock
      if (s.phase.at === "starting") drop(s);
      else stop(s);
    }
  }
});
