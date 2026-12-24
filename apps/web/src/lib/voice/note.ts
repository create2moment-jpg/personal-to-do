/**
 * A voice note (B-178): up to ten minutes with Pause, the words as they come, then one note in the Inbox. Like the rest of
 * speaking it lives in memory only and belongs to the app, not to a page: changing the page never ends it. Nothing is
 * let go of before it is in a note or the owner discarded it; the browser asks before the page is closed.
 */
import type { QueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { api } from "../api";
import { errorText } from "../errors";
import { errorStatus } from "../fieldSaver";
import { onLockSignal } from "../lockSignal";
import { fileMarkdown } from "../noteFiles";
import { randomId } from "../noteSaver";
import { toWav } from "../speaking";
import { askBeforeLosing, registerUnsaved } from "../unsaved";
import { Cutter, type Part } from "./cuts";
import { mayStartHere } from "./fields";
import { type Tap, tapSound } from "./pcm";
import { announce, microphoneRefusal, onRecordingAsked, refusal, sessions } from "./controller";

export const NOTE_SECONDS = 600;
const GAP = "[not understood]";

export type { Part };
export interface VoiceNote {
  at: "starting" | "recording" | "paused" | "working" | "saving" | "failed";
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
  /** The recording once it is kept with the files, and the key of the note last sent. */
  url?: string;
  sent?: { body: string; key: string };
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

export function bodyOf(made: Date, words: string, file?: string): string {
  // what was said is text, not a heading or a list
  return [`Voice note, ${dayOf(made)}, ${timeOf(made)}`, words.replace(/^([#>*+-])/, "\\$1"), file].filter(Boolean).join("\n\n");
}

const elapsed = (n: VoiceNote) => n.before + (n.at === "recording" ? performance.now() - n.since : 0);

const release = (n: VoiceNote) => {
  clearInterval(n.timer);
  n.tap?.close();
  n.stream?.getTracks().forEach((t) => t.stop());
};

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

export function resumeNote() {
  const n = note;
  if (n?.at !== "paused") return;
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
  const n: VoiceNote = { at: "starting", seconds: 0, parts: [], keep: false, why: "", heard: false, made: new Date(), abort: new AbortController(), qc, before: 0, since: 0, project: /^#\/project\/([^/?]+)/.exec(window.location.hash)?.[1] };
  note = n;
  changed();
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
      // the cuts are used only when they heard all of it; a short recording is sent whole, as it always was
      if (cutter?.sent && cutter.heard / cutter.rate >= recorded - 2) return void hearRest(n, cutter);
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
  } catch (e) {
    if (!live(n)) return;
    discardNote();
    microphoneRefusal(e);
  }
}

/** Most of it is words already: only the rest is left to send. */
async function hearRest(n: VoiceNote, cutter: Cutter) {
  n.at = "working";
  changed();
  await cutter.finish();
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
    const words = wordsOf(n.parts);
    let file = "";
    if (n.keep && n.sound) {
      // words made from cuts leave the sound as the browser recorded it: it is kept as a WAV like every other
      if (n.sound.type !== "audio/wav") n.sound = await toWav(n.sound, NOTE_SECONDS);
      if (!live(n)) return;
      const d = n.made;
      const name = `Voice note ${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")} ${timeOf(d).replace(":", "")}.wav`;
      n.url ??= (await api.uploadNoteFile(new File([n.sound], name, { type: "audio/wav" }), undefined, true)).url;
      file = fileMarkdown(name, n.url, n.sound.size);
    }
    if (!live(n)) return;
    const body = bodyOf(n.made, words, file);
    if (n.sent?.body !== body) n.sent = { body, key: randomId() }; // the same key when an answer was lost: no second note
    const spoken = { title: titleOf(words), body, client_key: n.sent.key };
    const made = await api.addSpokenNote({ ...spoken, project_id: n.project }).catch((e) => {
      if (!n.project || errorStatus(e) !== 404) throw e;
      return api.addSpokenNote(spoken); // the project is gone by now: into the Inbox, never lost
    });
    if (!live(n)) return;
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
    if (live(n)) fail(n, `No note was made: ${errorText(e)}`);
  }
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
  if (s.type === "lock-closed") stopNote();
});
