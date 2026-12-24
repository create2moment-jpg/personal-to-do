// @vitest-environment jsdom
// A voice note loses nothing: a gap is said, a failure keeps the sound, the note is made once.
import { QueryClient } from "@tanstack/react-query";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), plain: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(said.plain, said) }));
// what the browser recorded is turned into `decoded.whole`; a WAV stays what it is
const decoded = vi.hoisted(() => ({ whole: undefined as Blob | undefined }));
vi.mock("../speaking", async (real) => ({ ...(await real<object>()), toWav: async (b: Blob) => (b.type === "audio/wav" ? b : (decoded.whole ?? new Blob(["wav"], { type: "audio/wav" }))) }));
// the samples are given by hand; without a tap (jsdom has none) the whole sound is sent
// jsdom's Blob has no arrayBuffer; browsers' does
Blob.prototype.arrayBuffer ??= function (this: Blob) {
  return new Promise<ArrayBuffer>((done) => {
    const reader = new FileReader();
    reader.onload = () => done(reader.result as ArrayBuffer);
    reader.readAsArrayBuffer(this);
  });
};
const heard = vi.hoisted(() => ({ block: undefined as undefined | ((s: Float32Array) => void), on: false }));
vi.mock("./pcm", () => ({ tapSound: async (_s: unknown, block: (s: Float32Array) => void) => (heard.on ? ((heard.block = block), { rate: 100, flush: async () => {}, close: () => {} }) : null) }));
import { api } from "../api";
import { encodeWav } from "../speaking";
import { sendLockSignal } from "../lockSignal";
import { lockClock } from "../lockOrder";
import { markRestored } from "../restoreGuard";
import { bodyOf, discardNote, noteIsShut, pauseNote, resumeNote, retryNote, setKeep, startVoiceNote, stopNote, takeWhatThereIs, titleOf, voiceNote, wordsOf } from "./note";

class Recorder {
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable?: (e: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
  }
  pause() {
    this.state = "paused";
  }
  resume() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["x"]) });
    this.onstop?.();
  }
}
const track = { stop: vi.fn(), enabled: true };
const qc = new QueryClient();
const settle = () => vi.advanceTimersByTimeAsync(50);
const words = vi.spyOn(api, "speechVoiceNote");
const create = vi.spyOn(api, "addSpokenNote");
const upload = vi.spyOn(api, "uploadNoteFile");
const asks = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const record = async () => {
  await startVoiceNote(qc);
  await vi.advanceTimersByTimeAsync(2000);
  expect(voiceNote()?.at).toBe("recording");
};

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] });
  vi.clearAllMocks();
  vi.spyOn(api, "speechStatus").mockResolvedValue({ enabled: true, available: true } as never);
  words.mockImplementation(async (_w, _s, onPart) => (onPart("pelicans land", false), onPart("at noon", false), { text: "pelicans land at noon", missed: false }));
  create.mockImplementation(async (sent) => ({ id: "n1", rev: 1, body: sent.body }) as never);
  vi.spyOn(api, "updateNote").mockResolvedValue({ id: "n1" } as never);
  upload.mockResolvedValue({ name: "a.wav", url: `/api/notes/files/${"a".repeat(64)}.wav` } as never);
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [track] }) } });
});
afterEach(() => {
  discardNote();
  qc.clear();
  vi.useRealTimers();
});

it("title from the first words, the date, and a gap that can be seen", () => {
  expect(titleOf("Ideas for the radar model, part two: fuse the point clouds early.")).toBe("Ideas for the radar model, part two");
  expect(titleOf("[not understood]")).toBe("Voice note");
  expect(wordsOf([{ words: "one", missed: false }, { words: "two", missed: true }, { words: "", missed: true }])).toBe("one two [not understood] [not understood]");
  expect(bodyOf(new Date(2026, 11, 24, 10, 5), "# not a heading")).toBe("Voice note, 24 Dec 2026, 10:05\n\n\\# not a heading");
});

it("paused time does not count; the note is made once, without the recording unless ticked", async () => {
  await record();
  pauseNote();
  expect(track.enabled).toBe(false);
  await vi.advanceTimersByTimeAsync(5000);
  resumeNote();
  await vi.advanceTimersByTimeAsync(1000);
  expect(voiceNote()?.seconds).toBe(3);
  stopNote();
  await settle();
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]![0]).toMatchObject({ title: "pelicans land at noon" });
  expect(upload).not.toHaveBeenCalled();
  expect(voiceNote()).toBeUndefined();
  expect(asks()).toBe(false);
});

it("ticked: the recording is kept with the note", async () => {
  await record();
  setKeep(true);
  stopNote();
  await settle();
  expect(upload).toHaveBeenCalledOnce();
  expect(vi.mocked(api.updateNote).mock.calls[0]![1].body).toContain(".wav");
});

it("ten minutes is the end of it, and the words come", async () => {
  await record();
  await vi.advanceTimersByTimeAsync(600_000);
  expect(create).toHaveBeenCalledOnce();
});

it("the engine fails half-way: what came stays, the sound too; Try again, then the note", async () => {
  words.mockImplementationOnce(async (_w, _s, onPart) => {
    onPart("pelicans land", false);
    throw new Error("the speech engine stopped.");
  });
  await record();
  stopNote();
  await settle();
  expect(voiceNote()).toMatchObject({ at: "failed", heard: false, parts: [{ words: "pelicans land" }] });
  expect(voiceNote()!.sound).toBeDefined();
  expect(asks()).toBe(true);
  expect(create).not.toHaveBeenCalled();
  retryNote();
  await settle();
  expect(create).toHaveBeenCalledOnce();
});

it("a note of what there is says that it is not all", async () => {
  words.mockImplementationOnce(async (_w, _s, onPart) => {
    onPart("pelicans land", false);
    throw new Error("broke off");
  });
  await record();
  stopNote();
  await settle();
  takeWhatThereIs();
  await settle();
  expect(create.mock.calls[0]![0].body).toContain("pelicans land [not understood]");
});

it("no note can be made: the words stay, the same key again", async () => {
  create.mockRejectedValueOnce(new Error("the server does not answer"));
  await record();
  stopNote();
  await settle();
  expect(voiceNote()).toMatchObject({ at: "failed", heard: true });
  retryNote();
  await settle();
  expect(words).toHaveBeenCalledOnce();
  expect(create.mock.calls[1]![0].client_key).toBe(create.mock.calls[0]![0].client_key);
});

it("Lock now ends the recording and keeps it", async () => {
  await record();
  sendLockSignal({ type: "lock-closed" });
  await settle();
  expect(track.stop).toHaveBeenCalled();
  expect(create).toHaveBeenCalledOnce();
});

/** Loud, a pause at 17 s, loud again: fed as the recording goes. */
async function talk(seconds: number) {
  for (let s = 0; s < seconds; s++) {
    heard.block!(Float32Array.from({ length: 100 }, (_, i) => (s === 17 ? 0 : i % 2 ? 0.3 : -0.3)));
    await vi.advanceTimersByTimeAsync(1000);
  }
}

it("words come while still talking; after Stop only the rest is sent", async () => {
  heard.on = true;
  let n = 0;
  words.mockImplementation(async () => ({ text: `cut ${++n}`, missed: false }));
  await startVoiceNote(qc);
  await talk(24);
  expect(voiceNote()).toMatchObject({ at: "recording", parts: [{ words: "cut 1" }] });
  setKeep(true);
  stopNote();
  await settle();
  expect(words).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[0]![0].body).toContain("cut 1 cut 2");
  // the recording kept with it is a WAV, not what the browser recorded
  expect((upload.mock.calls[0]![0] as File).size).toBe("wav".length);
});

it("a cut that cannot be done: a gap, the whole sound stays, Try again sends it all", async () => {
  words.mockReset();
  words.mockRejectedValueOnce(new Error("broke")).mockRejectedValueOnce(new Error("broke")).mockResolvedValueOnce({ text: "the rest", missed: false });
  await startVoiceNote(qc);
  await talk(24);
  stopNote();
  await settle();
  expect(voiceNote()).toMatchObject({ at: "failed", heard: false });
  expect(wordsOf(voiceNote()!.parts)).toBe("[not understood] the rest");
  expect(create).not.toHaveBeenCalled();
  words.mockResolvedValueOnce({ text: "all of it", missed: false });
  retryNote();
  await settle();
  expect(create.mock.calls[0]![0].body).toContain("all of it");
  heard.on = false;
});

it.each([false, true])("the answer to the save is lost and Keep is changed (ticked first: %s): one note, the recording added to it", async (first) => {
  const update = vi.spyOn(api, "updateNote").mockResolvedValue({ id: "n1" } as never);
  create.mockReset();
  create.mockRejectedValueOnce(new Error("the answer was lost"));
  create.mockImplementation(async (sent) => ({ id: "n1", rev: 1, body: sent.body }) as never);
  await record();
  setKeep(first);
  stopNote();
  await settle();
  setKeep(!first);
  retryNote();
  await settle();
  expect(create).toHaveBeenCalledTimes(2);
  expect(create.mock.calls[1]![0]).toEqual(create.mock.calls[0]![0]); // the same key and the same text
  expect(update).toHaveBeenCalledTimes(first ? 0 : 1);
  if (!first) expect(update.mock.calls[0]![1].body).toContain(".wav");
  expect(voiceNote()).toBeUndefined();
});

it("the recording cannot be added: the note is not made again", async () => {
  const update = vi.spyOn(api, "updateNote").mockResolvedValue({ id: "n1" } as never);
  vi.spyOn(api, "note").mockResolvedValue({ id: "n1", rev: 2, body: "as it is now" } as never);
  create.mockResolvedValue({ id: "n1", rev: 1, body: "Voice note" } as never);
  upload.mockRejectedValueOnce(new Error("disk full"));
  await record();
  setKeep(true);
  stopNote();
  await settle();
  expect(voiceNote()).toMatchObject({ at: "failed", id: "n1" });
  expect(voiceNote()!.why).toContain("The note is saved");
  retryNote();
  await settle();
  expect(create).toHaveBeenCalledOnce();
  expect(update.mock.calls[0]![1]).toMatchObject({ base_rev: 2 });
  expect(update.mock.calls[0]![1].body).toMatch(/^as it is now[\s\S]*\.wav/);
});

const told = () => [...said.plain.mock.calls, ...said.success.mock.calls, ...said.error.mock.calls].map((c) => String(c[0]));

it.each(["arrives", "fails"])("Discard while it is being saved (the save %s): the person is told what there is", async (how) => {
  let answer = () => {};
  create.mockImplementationOnce(
    () => new Promise((ok, no) => (answer = () => (how === "arrives" ? ok({ id: "n1", rev: 1, body: "x" } as never) : no(new Error("lost"))))),
  );
  await record();
  setKeep(true);
  stopNote();
  await settle();
  expect(voiceNote()?.at).toBe("saving");
  discardNote();
  answer();
  await settle();
  expect(voiceNote()).toBeUndefined();
  expect(told()).toContain(how === "arrives" ? "The voice note was saved already: it is in the Inbox" : "The voice note may have been saved already: look in the Inbox");
  expect(upload).not.toHaveBeenCalled(); // what was discarded is not sent after
});

it.each([true, false])("Discard after a failed save (the note is there: %s): said too", async (made) => {
  if (made) upload.mockRejectedValueOnce(new Error("disk full"));
  else create.mockRejectedValueOnce(new Error("lost"));
  await record();
  setKeep(true);
  stopNote();
  await settle();
  discardNote();
  expect(told()).toContain(made ? "The voice note was saved already: it is in the Inbox" : "The voice note may have been saved already: look in the Inbox");
});

it("Discard while the recording is being added: it is not added, and the note is said to be there", async () => {
  let answer = () => {};
  upload.mockImplementationOnce(() => new Promise((ok) => (answer = () => ok({ name: "a.wav", url: "/api/notes/files/a.wav" } as never))));
  await record();
  setKeep(true);
  stopNote();
  await settle();
  discardNote();
  answer();
  await settle();
  expect(api.updateNote).not.toHaveBeenCalled();
  expect(told().filter((t) => t.includes("saved already"))).toHaveLength(1);
});

it.each([1500, 6000])("the samples stopped %s ms before the end: that sound is sent as a cut of its own", async (missing) => {
  heard.on = true;
  decoded.whole = encodeWav(new Float32Array((24 + missing / 1000) * 16000).fill(0.2), 16000);
  let n = 0;
  words.mockImplementation(async () => ({ text: `cut ${++n}`, missed: false }));
  await startVoiceNote(qc);
  await talk(24);
  await vi.advanceTimersByTimeAsync(missing);
  stopNote();
  // the file is read outside the faked clock
  for (let i = 0; i < 20 && words.mock.calls.length < 3; i++) {
    await new Promise((done) => setImmediate(done));
    await settle();
  }
  await settle();
  expect(words).toHaveBeenCalledTimes(3);
  const tail = (words.mock.calls[2]![0].size - 44) / 32000;
  expect(tail).toBeGreaterThanOrEqual(missing / 1000);
  expect(tail).toBeLessThan(missing / 1000 + 0.5);
  expect(create.mock.calls[0]![0].body).toContain("cut 1 cut 2 cut 3");
  heard.on = false;
  decoded.whole = undefined;
});

it("on the Vault page the recording pauses, and does not go on until it is left", async () => {
  await record();
  location.hash = "#/vault";
  await settle();
  expect(voiceNote()?.at).toBe("paused");
  expect(track.enabled).toBe(false);
  resumeNote();
  expect(voiceNote()?.at).toBe("paused");
  location.hash = "#/today";
  await settle();
  resumeNote();
  expect(voiceNote()?.at).toBe("recording");
});

// a voice note begun over a locked note or board is as locked as it
const openLock = () => qc.setQueryData(["lock"], { unlocked: true, asked: lockClock() });
const over = (kind: "note" | "board", secret = true) => (document.body.innerHTML = `<article data-lock-kind="${kind}" data-lock-id="x1"${secret ? " data-secret" : ""}></article>`);
const locks = (locked: boolean) => {
  vi.spyOn(api, "note").mockResolvedValue({ locked } as never);
  vi.spyOn(api, "board").mockResolvedValue({ board: { locked } } as never);
};
afterEach(() => void (document.body.innerHTML = ""));

it.each(["note", "board"] as const)("over a locked %s, the lock closing while recording: nothing is saved until it is open, and then locked", async (kind) => {
  over(kind);
  openLock();
  locks(true);
  await record();
  sendLockSignal({ type: "lock-closed" });
  await settle();
  expect(create).not.toHaveBeenCalled();
  expect(voiceNote()).toMatchObject({ at: "waiting" });
  expect(noteIsShut()).toBe(true);
  openLock();
  await settle();
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]![0]).toMatchObject({ locked: true });
});

it.each(["note", "board"] as const)("over a locked %s, locked while the words are made: a locked note, the recording stored for it", async (kind) => {
  over(kind);
  openLock();
  locks(true);
  const update = vi.spyOn(api, "updateNote").mockResolvedValue({ id: "n1" } as never);
  create.mockResolvedValue({ id: "n1", rev: 1, locked: true, body: "Voice note" } as never);
  let answer = () => {};
  words.mockImplementationOnce(() => new Promise((done) => (answer = () => done({ text: "secret plan", missed: false }))));
  await record();
  setKeep(true);
  stopNote();
  await settle();
  sendLockSignal({ type: "lock-closed" });
  answer();
  await settle();
  expect(create).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  openLock();
  await settle();
  expect(create.mock.calls[0]![0]).toMatchObject({ locked: true });
  expect(upload.mock.calls[0]![1]).toBe("n1"); // sealed with the note, never an open file
  expect(update.mock.calls[0]![1].body).toContain(".wav");
  expect(voiceNote()).toBeUndefined();
});

it.each(["note", "board"] as const)("over a locked %s, locked while it waits after a failure: Try again makes no open note", async (kind) => {
  over(kind);
  openLock();
  locks(true);
  words.mockRejectedValueOnce(new Error("broke"));
  await record();
  stopNote();
  await settle();
  sendLockSignal({ type: "lock-closed" });
  retryNote();
  await settle();
  expect(create).not.toHaveBeenCalled();
  openLock();
  await settle();
  expect(create.mock.calls[0]![0]).toMatchObject({ locked: true });
});

it.each(["signal", "elsewhere"])("an open note that gets locked before the save (%s): a locked note", async (how) => {
  over("note", false);
  openLock();
  locks(how === "elsewhere");
  await record();
  if (how === "signal") sendLockSignal({ type: "item-locked", kind: "note", id: "x1" });
  stopNote();
  await settle();
  expect(create.mock.calls[0]![0]).toMatchObject({ locked: true });
});

// B-179: started on a project's page, the note is filed there; with its lock and its one key
it.each([
  ["open", false],
  ["locked", true],
])("started on a project's page: the %s note is filed in the project", async (_what, secret) => {
  window.location.hash = "#/project/p1";
  if (secret) {
    openLock();
    over("note");
  }
  await record();
  window.location.hash = "#/today"; // gone elsewhere while speaking: the note stays the project's
  stopNote();
  await settle();
  expect(create).toHaveBeenCalledOnce();
  expect(create.mock.calls[0]![0]).toMatchObject({ project_id: "p1" });
  expect(create.mock.calls[0]![0].locked).toBe(secret ? true : undefined);
  document.body.innerHTML = "";
  window.location.hash = "";
});

it("the project is gone by then: the locked note goes to the Inbox, still locked, under the same key", async () => {
  window.location.hash = "#/project/gone";
  openLock();
  over("note");
  create.mockRejectedValueOnce(Object.assign(new Error("no such project"), { status: 404 }));
  await record();
  stopNote();
  await settle();
  expect(create).toHaveBeenCalledTimes(2);
  const [first, second] = create.mock.calls.map((c) => c[0]);
  expect(second).toMatchObject({ locked: true, client_key: first!.client_key });
  expect(second!.project_id).toBeUndefined();
  document.body.innerHTML = "";
  window.location.hash = "";
});

// last: a restore lasts as long as the page
it("after a restore the note is still added: the calls only add", async () => {
  markRestored();
  create.mockRestore();
  words.mockRestore();
  const sent = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) =>
    String(url).startsWith("/api/speech") ? Response.json({ text: "kept after a restore" }) : Response.json({ id: "n2" }, { status: 201 }),
  );
  await record();
  stopNote();
  await settle();
  expect(voiceNote()).toBeUndefined();
  expect(sent.mock.calls.map((c) => String(c[0]))).toEqual(["/api/speech/text?stream=true&kind=voice-note", "/api/notes"]);
});
