/**
 * A voice note (B-178): up to ten minutes with Pause, the words as they come, then one note in the Inbox. Like the rest of
 * speaking it lives in memory only and belongs to the app, not to a page: changing the page never ends it. Nothing is
 * let go of before it is in a note or the owner discarded it; the browser asks before the page is closed.
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api, ApiError } from "../api";
import type { LockStatus } from "../lock";
import type { Note } from "../types";
import { lockWasClosed, stillCounts } from "../lockOrder";
import { errorText } from "../errors";
import { errorStatus } from "../fieldSaver";
import { onLockSignal } from "../lockSignal";
import { fileMarkdown } from "../noteFiles";
import { randomId } from "../noteSaver";
import { toWav } from "../speaking";
import { askBeforeLosing, registerUnsaved } from "../unsaved";
import { Cutter, type Part } from "./cuts";
import { focusedNow, itemOf, mayStartHere } from "./fields";
import { type Tap, tapSound } from "./pcm";
import { announce, microphoneRefusal, onRecordingAsked, refusal, sessions } from "./controller";

export const NOTE_SECONDS = 600;
const GAP = "[not understood]";

export type { Part };
export interface VoiceNote {
  /** "waiting": it is a locked one and the lock is closed. */
  at: "starting" | "recording" | "paused" | "working" | "saving" | "waiting" | "failed";
  /** The notes and boards open when it began, and whether it is as locked as one of them. */
  over: ReturnType<typeof itemOf>["items"];
  locked: boolean;
  /** The note once it is made. */
  id?: string;
  seconds: number;
  parts: Part[];
  /** Keep the recording with the note. */
  keep: boolean;
  sound?: Blob;
  why: string;
  /** The words are all there; only the note could not be made. */
  heard: boolean;
  made: Date;
  /** Started on a project's page: the note is filed there. */
  project?: string;
  stream?: MediaStream;
  recorder?: MediaRecorder;
  /** Words while the recording goes on: the sound's samples, cut at pauses. */
  tap?: Tap;
  cutter?: Cutter;
  /** The gaps of cuts that failed are already marked in the words. */
  marked?: boolean;
  abort: AbortController;
  qc: QueryClient;
  /** The recording once it is kept with the files. */
  url?: string;
  /** One key for the whole life of the voice note, and whether a note was asked for with it. */
  key: string;
  sent?: boolean;
  timer?: ReturnType<typeof setInterval>;
  /** Recorded milliseconds before the last start or resume, and when that was. */
  before: number;
  since: number;
}

let note: VoiceNote | undefined;
export const voiceNote = () => note;
const listeners = new Set<() => void>();
let changes = 0;
export const noteChanges = () => changes;
export const onNote = (fn: () => void) => {
  listeners.add(fn);
  return () => void listeners.delete(fn);
};
const changed = () => {
  changes++;
  listeners.forEach((f) => f());
};
const live = (n: VoiceNote) => note === n;
/** The microphone is (or is about to be) in use by the voice note. */
export const noteRecords = () => !!note && (note.at === "starting" || note.at === "recording" || note.at === "paused");

const lockOpen = (qc: QueryClient) => {
  const lock = qc.getQueryData<LockStatus>(["lock"]);
  return !!lock?.unlocked && stillCounts(lock);
};
/** Its words, its sound and the note are not to be had until the lock is open. */
export const noteIsShut = () => !!note?.locked && !lockOpen(note.qc);

/** Locked from another window or device: nothing told this one. */
async function lockedNow(n: VoiceNote): Promise<boolean> {
  for (const { kind, id } of n.over) {
    try {
      if ((kind === "note" ? await api.note(id) : (await api.board(id)).board).locked) return true;
    } catch (e) {
      if (e instanceof ApiError && e.status === 423) return true;
      if (!(e instanceof ApiError && e.status === 404)) throw e; // not known: better no note yet than an open one
    }
  }
  return false;
}

askBeforeLosing(() => !!note && note.at !== "starting");
registerUnsaved(() => !!note && note.at !== "starting");

export const wordsOf = (parts: Part[]) =>
  parts
    .map((p) => (p.missed ? `${p.words.trim()} ${GAP}` : p.words).trim())
    .filter(Boolean)
    .join(" ");

/** The first words, cut at a word, without the gaps' marks. */
export function titleOf(words: string): string {
  const text = words.split(GAP).join(" ").trim();
  // the first sentence or heading, when it says something on its own
  const first = text.split(/(?<=[.!?:])\s/)[0]!;
  const all = (first.split(/\s+/).length >= 3 ? first : text).split(/\s+/).filter(Boolean);
  let title = "";
  for (const w of all.slice(0, 8)) {
    if (title && title.length + w.length + 1 > 60) break;
    title = title ? `${title} ${w}` : w;
  }
  return title.replace(/[.,;:!?–-]+$/, "").slice(0, 80) || "Voice note";
}

const dayOf = (d: Date) => d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const timeOf = (d: Date) => d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

export function bodyOf(made: Date, words: string): string {
  // what was said is text, not a heading or a list
  return [`Voice note, ${dayOf(made)}, ${timeOf(made)}`, words.replace(/^([#>*+-])/, "\\$1")].filter(Boolean).join("\n\n");
}

const elapsed = (n: VoiceNote) => n.before + (n.at === "recording" ? performance.now() - n.since : 0);

const release = (n: VoiceNote) => {
  clearInterval(n.timer);
  n.tap?.close();
  n.stream?.getTracks().forEach((t) => t.stop());
};

/** Discard is for what is here; a note that was asked for is not taken back, and that is said. */
const toldMade = (id: string) =>
  void toast("The voice note was saved already: it is in the Inbox", { duration: 15_000, action: { label: "Open", onClick: () => void (window.location.hash = `#/notes/${id}`) } });
const toldMaybe = () => void toast("The voice note may have been saved already: look in the Inbox", { duration: 15_000 });

export function discardNote() {
  const n = note;
  if (!n) return;
  note = undefined;
  n.abort.abort();
  n.cutter?.cancel();
  if (n.recorder && n.recorder.state !== "inactive") n.recorder.stop();
  release(n);
  changed();
  announce("Voice note discarded.");
  // while it is being saved the answer is still to come: it is said then
  if (n.at === "saving") return;
  if (n.id) toldMade(n.id);
  else if (n.sent) toldMaybe();
}

export function setKeep(keep: boolean) {
  if (!note) return;
  note.keep = keep;
  changed();
}

export function pauseNote() {
  const n = note;
  if (n?.at !== "recording") return;
  n.before = elapsed(n);
  n.at = "paused";
  n.recorder!.pause();
  n.stream?.getTracks().forEach((t) => (t.enabled = false)); // nothing is heard while it waits
  changed();
}

/** Passwords are read out and typed there: nothing is recorded (as dictation, lib/voice/fields.ts). */
const onVault = () => window.location.hash.startsWith("#/vault");
if (typeof window !== "undefined")
  window.addEventListener("hashchange", () => {
    if (onVault()) pauseNote();
  });

export function resumeNote() {
  const n = note;
  if (n?.at !== "paused") return;
  if (onVault()) return refusal("Nothing is recorded on the Vault page.");
  n.stream?.getTracks().forEach((t) => (t.enabled = true));
  n.recorder!.resume();
  n.since = performance.now();
  n.at = "recording";
  changed();
}

export function stopNote() {
  const n = note;
  if (!n) return;
  if (n.at === "starting") return discardNote();
  if ((n.at === "recording" || n.at === "paused") && n.recorder!.state !== "inactive") n.recorder!.stop();
}

export async function startVoiceNote(qc: QueryClient) {
  if (note) {
    toast(noteRecords() ? "A voice note is being recorded already" : "The last voice note is not saved yet", { id: "spoken-first" });
    return;
  }
  if (sessions().some((s) => s.phase.at === "starting" || s.phase.at === "recording")) {
    toast("A recording is running already", { id: "spoken-first" });
    return;
  }
  if (!mayStartHere(null)) return refusal("Speaking is not offered here.");
  if (!navigator.mediaDevices?.getUserMedia) return refusal("The browser gives no microphone here. It does on this computer's own address (127.0.0.1) and over https.");
<<<<<<< HEAD
  const n: VoiceNote = { at: "starting", seconds: 0, parts: [], keep: false, why: "", heard: false, made: new Date(), abort: new AbortController(), qc, before: 0, since: 0, project: /^#\/project\/([^/?]+)/.exec(window.location.hash)?.[1] };
=======
  const open = itemOf(focusedNow());
  const n: VoiceNote = { key: randomId(), over: open.items, locked: open.locked, at: "starting", seconds: 0, parts: [], keep: false, why: "", heard: false, made: new Date(), abort: new AbortController(), qc, before: 0, since: 0 };
>>>>>>> 89d1515d
  note = n;
  changed();
  const unwatch = qc.getQueryCache().subscribe(() => {
    if (!live(n)) return unwatch();
    if (n.at === "waiting" && lockOpen(qc)) void save(n);
  });
  try {
    const status = await qc.fetchQuery({ queryKey: ["speech"], queryFn: api.speechStatus, staleTime: 30_000 });
    if (!live(n)) return;
    if (!status.enabled || !status.available) {
      discardNote();
      return refusal("Speaking is not set up yet. Settings, Notes has the one step it needs.");
    }
    const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    if (!live(n)) return stream.getTracks().forEach((t) => t.stop());
    n.stream = stream;
    const tap = await tapSound(stream, (samples) => {
      if (live(n) && n.at === "recording") n.cutter?.feed(samples);
    });
    if (!live(n)) {
      tap?.close();
      return stream.getTracks().forEach((t) => t.stop());
    }
    if (tap) {
      n.tap = tap;
      n.cutter = new Cutter(tap.rate, api.speechVoiceNote, () => {
        if (!live(n)) return;
        n.parts = n.cutter!.parts();
        changed();
      });
    }
    const chunks: Blob[] = [];
    const recorder = (n.recorder = new MediaRecorder(stream));
    recorder.ondataavailable = (e) => void chunks.push(e.data);
    recorder.onstop = async () => {
      const recorded = elapsed(n) / 1000;
      clearInterval(n.timer);
      await n.tap?.flush();
      release(n);
      if (!live(n)) return;
      n.sound = new Blob(chunks, { type: recorder.mimeType });
      const cutter = n.cutter;
      // a short recording is sent whole, as it always was
      if (cutter?.sent) return void hearRest(n, cutter, recorded);
      cutter?.cancel();
      n.parts = [];
      void hear(n);
    };
    recorder.onerror = () => stopNote(); // what was recorded until then is kept
    recorder.start(1000);
    n.since = performance.now();
    n.at = "recording";
    n.timer = setInterval(() => {
      const seconds = Math.floor(elapsed(n) / 1000);
      if (seconds >= NOTE_SECONDS) return stopNote();
      if (seconds !== n.seconds) {
        n.seconds = seconds;
        changed();
      }
    }, 250);
    changed();
    if (onVault()) pauseNote(); // gone there while the microphone was asked for
  } catch (e) {
    if (!live(n)) return;
    discardNote();
    microphoneRefusal(e);
  }
}

/** So much may lie between the recording's clock and its samples. */
const SLACK = 0.4;

/** The recording from `seconds` on: what the samples for the cuts did not get. */
async function soundAfter(n: VoiceNote, seconds: number) {
  const wav = await toWav(n.sound!, NOTE_SECONDS);
  const all = new Int16Array(await wav.arrayBuffer(), 44);
  const rate = 16_000;
  if (all.length / rate - seconds <= SLACK) return undefined;
  const from = Math.max(0, Math.floor((seconds - 0.1) * rate));
  return { samples: Float32Array.from(all.subarray(from), (x) => x / 32767), rate };
}

/** Most of it is words already: only the rest is left to send. */
async function hearRest(n: VoiceNote, cutter: Cutter, recorded: number) {
  n.at = "working";
  changed();
  let missed: { samples: Float32Array; rate: number } | undefined;
  try {
    const heard = cutter.heard / cutter.rate;
    if (recorded - heard > SLACK) missed = await soundAfter(n, heard);
  } catch {
    cutter.cancel();
    n.parts = [];
    return void hear(n); // the end cannot be had by itself: the whole is sent
  }
  if (!live(n)) return;
  await cutter.finish(missed);
  if (!live(n)) return;
  n.parts = cutter.parts();
  if (cutter.failed) {
    n.marked = true;
    return fail(n, `The words are not complete: ${cutter.failed}`);
  }
  if (!n.parts.length) return void hear(n);
  n.heard = true;
  await save(n);
}

/** From the sound to the words, then to the note; also "Try again". */
async function hear(n: VoiceNote) {
  n.at = "working";
  n.why = "";
  n.heard = false;
  const marked = n.marked;
  n.marked = false;
  n.abort = new AbortController();
  const had = n.parts;
  n.parts = [];
  changed();
  try {
    if (n.sound!.type !== "audio/wav") n.sound = await toWav(n.sound!, NOTE_SECONDS);
    if (!live(n)) return;
    const whole = await api.speechVoiceNote(n.sound!, n.abort.signal, (words, missed) => {
      if (!live(n)) return;
      n.parts = [...n.parts, { words, missed }];
      changed();
    });
    if (!live(n)) return;
    // answered in one piece; or a gap told only at the end: said, never dropped
    if (!n.parts.length && (whole.text || whole.missed)) n.parts = [{ words: whole.text, missed: whole.missed }];
    else if (whole.missed && !n.parts.some((p) => p.missed)) n.parts = [...n.parts, { words: "", missed: true }];
    if (!n.parts.length) return fail(n, "No words were heard.");
    n.heard = true;
    await save(n);
  } catch (e) {
    if (!live(n)) return;
    if (wordsOf(had).length > wordsOf(n.parts).length) {
      n.parts = had; // the longer of two tries stays
      n.marked = marked;
    }
    fail(n, `The words are not complete: ${errorText(e)}`);
  }
}

function fail(n: VoiceNote, why: string) {
  n.at = "failed";
  n.why = why;
  changed();
  announce(why);
}

async function save(n: VoiceNote) {
  n.at = "saving";
  changed();
  try {
    if (!n.locked && (await lockedNow(n))) n.locked = true;
    if (!live(n)) return;
    if (n.locked && !lockOpen(n.qc)) return wait(n);
    const words = wordsOf(n.parts);
    let sound: { name: string; blob: Blob } | undefined;
    if (n.keep && n.sound) {
      // words made from cuts leave the sound as the browser recorded it: it is kept as a WAV like every other
      if (n.sound.type !== "audio/wav") n.sound = await toWav(n.sound, NOTE_SECONDS);
      if (!live(n)) return;
      const d = n.made;
      sound = { name: `Voice note ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${timeOf(d).replace(":", "")}.wav`, blob: n.sound };
    }
<<<<<<< HEAD
    if (!live(n)) return;
    const body = bodyOf(n.made, words, file);
    if (n.sent?.body !== body) n.sent = { body, key: randomId() }; // the same key when an answer was lost: no second note
    const spoken = { title: titleOf(words), body, client_key: n.sent.key };
    const made = await api.addSpokenNote({ ...spoken, project_id: n.project }).catch((e) => {
      if (!n.project || errorStatus(e) !== 404) throw e;
      return api.addSpokenNote(spoken); // the project is gone by now: into the Inbox, never lost
    });
    if (!live(n)) return;
=======
    // one key and one text for every try, so that an answer that was lost makes no second note; the recording is
    // added to the note once it is there (and for a locked one it is stored for that note)
    const body = bodyOf(n.made, words);
    let made: Note;
    if (n.id) made = await api.note(n.id);
    else {
      n.sent = true;
      made = await api.addSpokenNote({ title: titleOf(words), body, client_key: n.key, ...(n.locked ? { locked: true } : {}) });
      n.id = made.id;
    }
    // it had arrived open before it was locked
    if (n.locked && made.locked === false) made = await api.lockNote(made.id);
    if (!live(n)) return toldMade(made.id);
    if (sound && !(n.url && made.body.includes(n.url))) {
      n.url ??= (await api.uploadNoteFile(new File([sound.blob], sound.name, { type: "audio/wav" }), n.locked ? made.id : undefined, true)).url;
      if (!live(n)) return toldMade(made.id);
      made = await api.updateNote(made.id, { body: `${made.body}\n\n${fileMarkdown(sound.name, n.url, sound.blob.size)}`, base_rev: made.rev });
    }
    if (!live(n)) return toldMade(made.id);
>>>>>>> 89d1515d
    note = undefined;
    changed();
    void n.qc.invalidateQueries({ queryKey: ["notes"] });
    void n.qc.invalidateQueries({ queryKey: ["project-page"] });
    const where = made.project_id ? "in the project" : "in the Inbox";
    announce(`The voice note is ${where}.`);
    const gaps = n.parts.some((p) => p.missed);
    toast.success(made.project_id ? "Voice note saved in the project" : "Voice note saved to the Inbox", {
      description: gaps ? "Part of it was not understood: the note says where." : undefined,
      duration: gaps ? 15_000 : 8000,
      action: { label: "Open", onClick: () => void (window.location.hash = `#/notes/${made.id}`) },
    });
  } catch (e) {
    if (!live(n)) {
      if (n.id) toldMade(n.id);
      else if (n.sent) toldMaybe();
      return;
    }
    if (n.locked && e instanceof ApiError && e.status === 423) {
      lockWasClosed();
      wait(n);
      return void n.qc.invalidateQueries({ queryKey: ["lock"] });
    }
    fail(n, n.id ? `The note is saved; the recording is not with it yet: ${errorText(e)}` : `No note was made: ${errorText(e)}`);
  }
}

function wait(n: VoiceNote) {
  n.at = "waiting";
  changed();
  announce("A voice note is waiting for the lock to be opened.");
}

export function retryNote() {
  const n = note;
  if (n?.at !== "failed") return;
  void (n.heard ? save(n) : hear(n));
}

/** The words that did come are taken as the note; it says that they are not all. */
export function takeWhatThereIs() {
  const n = note;
  if (n?.at !== "failed" || !wordsOf(n.parts)) return;
  if (!n.heard && !n.marked) n.parts = [...n.parts, { words: "", missed: true }];
  n.heard = true;
  void save(n);
}

onRecordingAsked(noteRecords);
// "Lock now" covers the page and its red sign: the microphone goes off, what was recorded is kept
onLockSignal((s) => {
  if (s.type === "item-locked") {
    if (note?.over.some((o) => o.id === s.id)) note.locked = true;
    else return;
  } else stopNote();
  changed(); // what is on screen goes now, not when the lock is read again
});
