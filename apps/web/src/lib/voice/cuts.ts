/**
 * A long recording is turned into words while it goes on (B-178): it is cut at pauses, about every 15 to 30 seconds and
 * at 40 at the latest (then at the quietest place), and the cuts are sent one at a time, in order. Nothing is left out
 * between two cuts. A cut that fails is tried once more and otherwise shows as a gap; the whole sound stays with the note.
 */
import { ApiError } from "../api";
import { encodeWav, toWav } from "../speaking";
import { errorText } from "../errors";

export interface Part {
  words: string;
  missed: boolean;
}

const FRAME = 0.05;
const FROM = 15;
const SOFT = 30;
const LATEST = 40;

/** Where to cut what is waiting, in samples; null while it is better to wait. */
export function cutAt(samples: Float32Array, rate: number): number | null {
  if (samples.length < FROM * rate) return null;
  const size = Math.round(FRAME * rate);
  const loud: number[] = [];
  for (let i = 0; i + size <= samples.length; i += size) {
    let sum = 0;
    for (let j = i; j < i + size; j++) sum += samples[j]! * samples[j]!;
    loud.push(Math.sqrt(sum / size));
  }
  // quiet is quiet against how loud this speaker is, never below a silent room's noise
  const usual = [...loud].sort((a, b) => a - b)[Math.floor(loud.length * 0.9)]!;
  const quiet = Math.max(0.006, usual * 0.12);
  const first = Math.round(FROM / FRAME);
  let run = 0;
  for (let i = first; i < loud.length; i++) {
    run = loud[i]! < quiet ? run + 1 : 0;
    // a clear pause; later on a shorter one will do
    const enough = i * FRAME >= SOFT ? 3 : 6;
    if (run === enough) return (i + 1 - Math.floor(enough / 2)) * size;
  }
  if (samples.length < LATEST * rate) return null;
  let best = 0;
  let least = Infinity;
  for (let i = Math.round(SOFT / FRAME); i + 4 <= Math.round(LATEST / FRAME); i++) {
    const sum = loud[i]! + loud[i + 1]! + loud[i + 2]! + loud[i + 3]!;
    if (sum < least) [least, best] = [sum, i];
  }
  return (best + 2) * size;
}

export type Send = (wav: Blob, signal: AbortSignal, onPart: (words: string, missed: boolean) => void) => Promise<{ text: string; missed: boolean }>;

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));

export class Cutter {
  /** Cuts made while the recording went on. */
  sent = 0;
  /** Samples heard in all. */
  heard = 0;
  /** Why a cut could not be turned into words; empty while all could. */
  failed = "";
  private blocks: Float32Array[] = [];
  private waiting = 0;
  private looked = 0;
  private done: Part[] = [];
  private current: Part[] = [];
  private queue: Promise<void> = Promise.resolve();
  private abort = new AbortController();

  constructor(
    readonly rate: number,
    private send: Send,
    private changed: () => void,
  ) {}

  parts = (): Part[] => [...this.done, ...this.current];

  feed(block: Float32Array) {
    this.blocks.push(block);
    this.waiting += block.length;
    this.heard += block.length;
    // looked at about once a second
    if (this.waiting < FROM * this.rate || this.waiting - this.looked < this.rate) return;
    this.looked = this.waiting;
    const all = this.joined();
    const at = cutAt(all, this.rate);
    if (at === null) return;
    this.blocks = [all.slice(at)];
    this.waiting = all.length - at;
    this.looked = 0;
    this.sent++;
    this.enqueue(all.slice(0, at));
  }

  /** The rest, any sound the samples missed at the end, and then the end of all of them. */
  finish(missed?: { samples: Float32Array; rate: number }): Promise<void> {
    const rest = this.joined();
    this.blocks = [];
    this.waiting = 0;
    if (rest.length > this.rate * 0.2) this.enqueue(rest);
    if (missed) this.enqueue(missed.samples, missed.rate);
    return this.queue;
  }

  cancel() {
    this.abort.abort();
    this.blocks = [];
  }

  private joined(): Float32Array {
    const all = new Float32Array(this.waiting);
    let at = 0;
    for (const b of this.blocks) {
      all.set(b, at);
      at += b.length;
    }
    return all;
  }

  private enqueue(samples: Float32Array, rate = this.rate) {
    this.queue = this.queue.then(() => this.turn(samples, rate));
  }

  private async turn(samples: Float32Array, rate: number) {
    const signal = this.abort.signal;
    let tries = 0;
    let busy = 0;
    while (!signal.aborted) {
      this.current = [];
      try {
        const wav = await toWav(encodeWav(samples, rate), samples.length / rate + 1);
        const whole = await this.send(wav, signal, (words, missed) => {
          if (signal.aborted) return;
          this.current.push({ words, missed });
          this.changed();
        });
        if (signal.aborted) return;
        if (!this.current.length && (whole.text || whole.missed)) this.current = [{ words: whole.text, missed: whole.missed }];
        else if (whole.missed && !this.current.some((p) => p.missed)) this.current.push({ words: "", missed: true });
        break;
      } catch (e) {
        if (signal.aborted) return;
        // another recording has the engine (another window): waited for, it is no failure of this one
        if (e instanceof ApiError && e.code === "BusyError" && busy++ < 150) await wait(2000);
        else if (tries++ < 1) await wait(1000);
        else {
          this.failed = errorText(e);
          this.current = [...this.current, { words: "", missed: true }];
          break;
        }
      }
    }
    if (signal.aborted) return;
    this.done = [...this.done, ...this.current];
    this.current = [];
    this.changed();
  }
}
