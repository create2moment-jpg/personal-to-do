// @vitest-environment jsdom
// Nothing that was said is lost without a word: leaving, a closed lock, a failed try, closing the page.
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const said = vi.hoisted(() => ({ info: vi.fn(), error: vi.fn(), dismiss: vi.fn(), plain: vi.fn() }));
vi.mock("sonner", () => ({ toast: Object.assign(said.plain, said) }));
vi.mock("../speaking", async (real) => ({ ...(await real<object>()), toWav: async () => new Blob(["wav"], { type: "audio/wav" }) }));
import { api, ApiError } from "../api";
import { sendLockSignal } from "../lockSignal";
import { again, APART, change, claim, drop, leave, type Place, register, spokenFor, start, stop } from "./controller";

class Recorder {
  state = "inactive";
  mimeType = "audio/webm";
  ondataavailable?: (e: { data: Blob }) => void;
  onstop?: () => void;
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    this.ondataavailable?.({ data: new Blob(["x"]) });
    this.onstop?.();
  }
}
const tracks = { stop: vi.fn() };
const me = Symbol("me");
const note = (id: string, more: Partial<Place> = {}): Place => ({ key: `note:${id}`, noteId: id, show: vi.fn(), ...more });
const settle = () => vi.advanceTimersByTimeAsync(50);
const asksBeforeClosing = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};
const speech = vi.spyOn(api, "speechText");
const record = async (place: Place) => {
  await start(place, me, false);
  await vi.advanceTimersByTimeAsync(1000);
  expect(spokenFor(place.key)?.phase.at).toBe("recording");
};
const message = () => said.info.mock.calls.at(-1)! as [string, { description: string; action: { onClick: () => void }; cancel: { onClick: () => void } }];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "performance", "Date"] });
  vi.clearAllMocks();
  localStorage.clear();
  speech.mockResolvedValue({ text: "pelicans at noon" });
  vi.stubGlobal("MediaRecorder", Recorder);
  Object.defineProperty(navigator, "mediaDevices", { configurable: true, value: { getUserMedia: async () => ({ getTracks: () => [tracks] }) } });
});
afterEach(() => {
  for (const k of ["note:a", "note:b", "capture"]) if (spokenFor(k)) drop(spokenFor(k)!);
  vi.useRealTimers();
});

it("leaving while it records stops the microphone and keeps the words for that place", async () => {
  const a = note("a");
  await record(a);
  leave(a.key, me);
  expect(tracks.stop).toHaveBeenCalled();
  await settle();
  expect(speech).toHaveBeenCalledWith(expect.anything(), { noteId: "a", boardId: undefined }, expect.anything());
  expect(spokenFor(a.key)).toMatchObject({ owner: null, phase: { at: "proposal", text: "pelicans at noon" } });
  expect(JSON.stringify(said.info.mock.calls)).not.toContain("pelicans"); // the note may be locked by now
  expect(asksBeforeClosing()).toBe(true);
  expect(JSON.stringify(localStorage)).not.toContain("pelicans");
  // another note can be spoken into meanwhile
  await record(note("b"));
  // back again
  expect(claim(note("b"), me)).toBe(false);
  expect(claim(a, me)).toBe(true);
  expect(spokenFor(a.key)).toMatchObject({ back: true, phase: { text: "pelicans at noon" } });
  expect(said.dismiss).toHaveBeenCalledWith((message()[1] as unknown as { id: string }).id);
});

it("corrected words are kept as corrected; Show that leads nowhere says it again; Discard ends it", async () => {
  const a = note("a");
  await record(a);
  spokenFor(a.key)!.recorder!.stop();
  await settle();
  change(spokenFor(a.key)!, "Pelicans at one");
  leave(a.key, me);
  await settle();
  expect(spokenFor(a.key)!.phase).toEqual({ at: "proposal", text: "Pelicans at one" });
  const before = said.info.mock.calls.length;
  message()[1].action.onClick();
  await settle();
  expect(a.show).toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(5000);
  expect(said.info.mock.calls.length).toBe(before + 1);
  message()[1].cancel.onClick();
  expect(spokenFor(a.key)).toBeUndefined();
  expect(asksBeforeClosing()).toBe(false);
});

it("shown again at once in the same place, nothing is said", async () => {
  const a = note("a");
  await record(a);
  spokenFor(a.key)!.recorder!.stop();
  await settle();
  leave(a.key, me);
  claim(a, Symbol("next"));
  await settle();
  expect(said.info).not.toHaveBeenCalled();
});

it("a failed try keeps the recording", async () => {
  const a = note("a");
  speech.mockRejectedValueOnce(new Error("busy"));
  await record(a);
  spokenFor(a.key)!.recorder!.stop();
  await settle();
  expect(spokenFor(a.key)!.phase).toEqual({ at: "failed", why: "busy" });
  expect(asksBeforeClosing()).toBe(true);
  await again(spokenFor(a.key)!);
  expect(spokenFor(a.key)!.phase).toEqual({ at: "proposal", text: "pelicans at noon" });
});

it("a lock that closes while a locked note is spoken into: nothing is sent, and it goes on after unlocking", async () => {
  const a = note("a", { locked: true });
  await record(a);
  sendLockSignal({ type: "lock-closed" });
  await settle();
  expect(tracks.stop).toHaveBeenCalled();
  expect(speech).not.toHaveBeenCalled();
  expect(spokenFor(a.key)!.phase.at).toBe("failed");
  await again(spokenFor(a.key)!);
  expect(spokenFor(a.key)!.phase.at).toBe("proposal");
});

it("a note without a lock is not touched by it, one locked meanwhile is", async () => {
  await record(note("a"));
  sendLockSignal({ type: "lock-closed" });
  expect(spokenFor("note:a")!.phase.at).toBe("recording");
  sendLockSignal({ type: "item-locked", kind: "note", id: "a" });
  sendLockSignal({ type: "lock-closed" });
  await settle();
  expect(spokenFor("note:a")!.phase.at).toBe("failed");
});

it("the note was deleted while it was recorded: the words are made all the same, and Show opens them apart", async () => {
  const a = note("a");
  vi.spyOn(api, "note").mockRejectedValue(new ApiError(404, "no such note"));
  vi.spyOn(api, "deletedNotes").mockResolvedValue({ items: [] } as never);
  speech.mockRejectedValueOnce(new ApiError(404, "no such note"));
  await record(a);
  leave(a.key, me);
  await settle();
  expect(speech).toHaveBeenLastCalledWith(expect.anything(), {}, expect.anything());
  expect(message()[1].description).toContain("deleted");
  message()[1].action.onClick();
  await settle();
  expect(a.show).not.toHaveBeenCalled();
  expect(spokenFor(a.key)).toMatchObject({ owner: APART, phase: { text: "pelicans at noon" } });
  // closed without a choice: still kept, and said again
  const before = said.info.mock.calls.length;
  leave(a.key, APART);
  await settle();
  expect(said.info.mock.calls.length).toBe(before + 1);
});

it("a deleted note that was locked: nothing is turned into words, and nothing is shown, while the lock is closed", async () => {
  const a = note("a");
  let unlocked = false;
  vi.spyOn(api, "note").mockRejectedValue(new ApiError(404, "no such note"));
  vi.spyOn(api, "deletedNotes").mockResolvedValue({ items: [{ id: "a", locked: true }] } as never);
  vi.spyOn(api, "lockStatus").mockImplementation(async () => ({ unlocked }) as never);
  speech.mockRejectedValueOnce(new ApiError(404, "no such note"));
  await record(a);
  leave(a.key, me);
  await settle();
  expect(speech).toHaveBeenCalledTimes(1);
  expect(spokenFor(a.key)!).toMatchObject({ place: { locked: true }, phase: { at: "failed" } });
  unlocked = true;
  // the lock closes while the program works: this page gives the request up
  speech.mockImplementationOnce((_s, _i, signal) => new Promise((_r, no) => signal.addEventListener("abort", () => no(new Error("given up")))));
  void again(spokenFor(a.key)!);
  await settle();
  sendLockSignal({ type: "lock-closed" });
  await settle();
  expect(spokenFor(a.key)!.phase).toEqual({ at: "failed", why: "the lock was closed." });
  await again(spokenFor(a.key)!);
  message()[1].action.onClick();
  await settle();
  expect(spokenFor(a.key)!.owner).toBe(APART);
  sendLockSignal({ type: "lock-closed" });
  expect(spokenFor(a.key)!.owner).toBeNull();
});

it("ended at once, or started twice, it says what is true", async () => {
  const a = note("a");
  await start(a, me, false);
  leave(a.key, me);
  await settle();
  expect(said.plain).toHaveBeenLastCalledWith("Nothing was recorded", expect.anything());
  await record(a);
  await start(note("b"), me, false);
  expect(said.plain).toHaveBeenLastCalledWith("A recording is running already", expect.anything());
  spokenFor(a.key)!.recorder!.stop();
  await settle();
  await start(a, Symbol("other pane"), false);
  expect(said.plain).toHaveBeenLastCalledWith(expect.stringContaining("not in the text yet"), expect.anything());
  expect(spokenFor(a.key)!.phase.at).toBe("proposal");
});

const place = (caret: () => string) => {
  const insert = vi.fn(() => true);
  const off = register(me, { place: note("a"), insert, caret });
  return { insert, off };
};
const say = async () => {
  await record(note("a"));
  stop(spokenFor("note:a")!);
  await settle();
};

it("insert at once: in where the recording began, with nothing left to check", async () => {
  const { insert, off } = place(() => "3:3");
  await say();
  expect(insert).toHaveBeenCalledWith("pelicans at noon");
  expect(spokenFor("note:a")).toBeUndefined();
  off();
});

it("the cursor moved meanwhile, or 'show me first': shown, never put somewhere else", async () => {
  let at = "3:3";
  const { insert, off } = place(() => at);
  await record(note("a"));
  at = "9:9";
  stop(spokenFor("note:a")!);
  await settle();
  expect(insert).not.toHaveBeenCalled();
  expect(spokenFor("note:a")).toMatchObject({ moved: true, phase: { at: "proposal" } });
  drop(spokenFor("note:a")!);
  localStorage.setItem("ppos.voice.showFirst", "1");
  at = "3:3";
  await say();
  expect(insert).not.toHaveBeenCalled();
  expect(spokenFor("note:a")?.phase.at).toBe("proposal");
  off();
});

it("the place is gone when the words arrive: kept, not inserted", async () => {
  const { insert, off } = place(() => "3:3");
  await record(note("a"));
  off();
  leave("note:a", me);
  await settle();
  expect(insert).not.toHaveBeenCalled();
  expect(spokenFor("note:a")).toMatchObject({ owner: null, phase: { at: "proposal" } });
});
