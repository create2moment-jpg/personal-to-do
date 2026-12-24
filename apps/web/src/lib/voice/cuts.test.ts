import { afterEach, beforeEach, expect, it, vi } from "vitest";

vi.mock("../speaking", async (real) => ({ ...(await real<object>()), toWav: async (b: Blob) => b }));
import { ApiError } from "../api";
import { cutAt, Cutter, type Send } from "./cuts";

const RATE = 100;
/** Speech is a loud alternation, a pause is silence. */
const sound = (...spans: [seconds: number, loud: boolean][]) => Float32Array.from(spans.flatMap(([s, loud]) => Array.from({ length: s * RATE }, (_, i) => (loud ? (i % 2 ? 0.3 : -0.3) : 0))));

it("cuts in the first pause after 15 seconds, and at 40 at the quietest place", () => {
  expect(cutAt(sound([14, true]), RATE)).toBeNull();
  expect(cutAt(sound([5, true], [1, false], [8, true]), RATE)).toBeNull();
  const at = cutAt(sound([18, true], [1, false], [3, true]), RATE)!;
  expect(at).toBeGreaterThanOrEqual(18 * RATE);
  expect(at).toBeLessThanOrEqual(19 * RATE);
  expect(cutAt(sound([39, true]), RATE)).toBeNull();
  const soft = sound([41, true]);
  soft.fill(0.02, 36 * RATE, 36 * RATE + 25); // a quieter place, no pause
  const forced = cutAt(soft, RATE)!;
  expect(forced).toBeGreaterThanOrEqual(36 * RATE);
  expect(forced).toBeLessThanOrEqual(36 * RATE + 25);
});

const feed = (c: Cutter, samples: Float32Array) => {
  for (let i = 0; i < samples.length; i += 50) c.feed(samples.slice(i, i + 50));
};
const long = sound([17, true], [1, false], [17, true], [1, false], [4, true]);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

it("sends one cut at a time, in order, and every sample once", async () => {
  const sizes: number[] = [];
  let running = 0;
  const send: Send = async (wav) => {
    expect(++running).toBe(1);
    await new Promise((done) => setTimeout(done, 100));
    running--;
    sizes.push((wav.size - 44) / 2);
    return { text: `cut ${sizes.length}`, missed: false };
  };
  const c = new Cutter(RATE, send, () => {});
  feed(c, long);
  expect(c.sent).toBe(2);
  const end = c.finish();
  await vi.runAllTimersAsync();
  await end;
  expect(c.parts().map((p) => p.words)).toEqual(["cut 1", "cut 2", "cut 3"]);
  expect(sizes.reduce((a, b) => a + b)).toBe(long.length);
  expect(c.failed).toBe("");
});

it("busy is waited for; a cut that fails twice is a gap, and the rest goes on", async () => {
  const busy = Object.assign(new ApiError(409, "busy"), { code: "BusyError" });
  const answers: (Error | string)[] = [busy, busy, busy, "one", new Error("engine"), new Error("engine"), "three"];
  const send: Send = async () => {
    const a = answers.shift()!;
    if (a instanceof Error) throw a;
    return { text: a, missed: false };
  };
  const c = new Cutter(RATE, send, () => {});
  feed(c, long);
  const end = c.finish();
  await vi.runAllTimersAsync();
  await end;
  expect(c.parts()).toEqual([{ words: "one", missed: false }, { words: "", missed: true }, { words: "three", missed: false }]);
  expect(c.failed).toBe("engine");
});

it("cancelled: nothing more is sent", async () => {
  const send = vi.fn<Send>(async () => ({ text: "x", missed: false }));
  const c = new Cutter(RATE, send, () => {});
  feed(c, long);
  c.cancel();
  await vi.runAllTimersAsync();
  expect(send).not.toHaveBeenCalled();
});
