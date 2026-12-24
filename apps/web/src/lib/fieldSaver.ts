/**
 * Saving one free-text field (People talking points, a Review section) without ever losing what was typed.
 *
 * - Every keystroke is kept in this browser (localStorage) until the server has confirmed it. After a reload,
 *   a crash, or a failed save the text comes back and is sent again.
 * - Saves go one at a time, each based on the text the server was last known to hold (`base`). The server refuses a
 *   save based on older text (another tab or device changed it): the two are then merged (fieldMerge.ts), by lines
 *   or with the other text first and yours below it, clearly marked. Nothing is overwritten.
 * - A failed save (offline, 503 while a restore runs, ...) says so with a toast and is retried; the text stays.
 * - The page being hidden or closed sends the pending text with a request that survives the page (keepalive).
 *
 * - Every send has a key the server notes. A copy whose answer never came is sent again with the same one: when it had
 *   arrived, the server says so and writes nothing, whatever the text is by now.
 *
 * The pieces that depend on the browser are injected, so this is testable without one. The notes keep their own
 * saver (noteSaver.ts); this one is for plain fields.
 */

import type { SaveKeys } from "./api";
import { hasCopy, type Merged, mergeFree, mergeLines } from "./fieldMerge";
import { randomId } from "./noteSaver";

export interface FieldStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
  removeItem(k: string): void;
}

export interface PendingCopy {
  value: string;
  base: string;
  at: string;
  /** Texts this browser sent whose outcome it never saw (a save in flight when the page closed). The server may hold one. */
  sent?: string[];
  /** The keys they were sent with (and those of sends before them), newest last. */
  keys?: string[];
}

/** One send of this browser whose outcome is not known. `text` is let go for older ones. */
interface Sent {
  text: string | null;
  /** None: a copy from before saves had keys. */
  key: string | null;
}
const KEPT_KEYS = 20;
const KEPT_TEXTS = 4;

export interface FieldSaverDeps {
  /** localStorage key of the unsaved copy. */
  key: string;
  /** Send `value`, based on `base`. Throw an error with `status` 409 when `base` is no longer what the server has. */
  send: (value: string, base: string, keepalive: boolean, keys: SaveKeys) => Promise<unknown>;
  /** The text the server has now (to merge after a conflict). */
  fetchServer: () => Promise<string>;
  /** The text shown in the field changed on its own (merged after a conflict, or restored after a reload). `old`: from
   *  what, when the field may show it (the caret stays beside its words). */
  onValue: (value: string, old?: string) => void;
  /** Resolves when the field can take another text (not in the middle of a composed letter). */
  quiet?: () => Promise<void>;
  /** A box of lines: two writers are merged line by line, without a marker and without asking. */
  lines?: boolean;
  /** The server has `value` now. */
  onSaved?: (value: string) => void;
  /** Tell the person: a failure (with a retry) or a conflict that was resolved by keeping both texts. */
  /** `kept` false: this browser could not keep a copy, the text is only on the page. */
  notify: (event: { kind: "error"; message: string; retry: () => void; status?: number; kept: boolean } | { kind: "conflict"; undone?: Merged["undone"] } | { kind: "restored" } | { kind: "ok" }) => void;
  /**
   * When the server holds another text than the one typed over, nothing is sent until the person has chosen. With
   * `keepBoth` only when it cannot be told whose text is the newer one, or both together are longer than `limit`.
   */
  keepBoth?: boolean;
  /** The most characters the server takes. */
  limit?: number;
  ask?: (theirs: string, mine: string, choose: { mine: () => void; theirs: () => void }) => void;
  store?: FieldStore | null;
  now?: () => Date;
  debounceMs?: number;
  retryMs?: number;
  /** Optional cap on automatic retries. Left out, retrying never gives up (the wait grows to `maxRetryMs`). */
  maxAutoRetries?: number;
  /** Longest wait between automatic retries. */
  maxRetryMs?: number;
}

export const errorCode = (e: unknown): string | undefined => (typeof e === "object" && e !== null && "code" in e ? String((e as { code?: unknown }).code) : undefined);
const newKey = () => `s${randomId()}`;

export function errorStatus(e: unknown): number | undefined {
  return typeof e === "object" && e !== null && "status" in e ? (e as { status?: number }).status : undefined;
}

export function readPending(store: FieldStore | null | undefined, key: string): PendingCopy | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingCopy>;
    if (typeof p.value !== "string" || typeof p.base !== "string") return null;
    const sent = Array.isArray(p.sent) ? p.sent.filter((x): x is string => typeof x === "string") : [];
    const keys = Array.isArray(p.keys) ? p.keys.filter((x): x is string => typeof x === "string") : [];
    return { value: p.value, base: p.base, at: p.at ?? "", sent, keys };
  } catch {
    return null;
  }
}

export class FieldSaver {
  value: string;
  /** What the server last confirmed (or was last known to hold). */
  base: string;
  failing = false;
  /** Typed in a field that sends only when it is left, and not left yet. */
  held = false;
  private shownError = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private inflight: Promise<void> | null = null;
  private autoRetries = 0;
  private closed = false;
  /** A question is open (`ask`): nothing is sent until it is answered. */
  private asking = false;
  /** Texts sent whose outcome is unknown: the server may hold one of them already. Newest last. */
  private maybeSent: Sent[] = [];
  /** A copy of which it cannot be told whether it arrived: it is never sent without asking. */
  private unsure = false;
  /** The unsaved text is also in this browser's storage. */
  private kept = true;

  constructor(
    private d: FieldSaverDeps,
    initial: string,
  ) {
    this.value = initial;
    this.base = initial;
  }

  /** Unsaved text exists (typed, or being sent, or failed). */
  get dirty(): boolean {
    return this.value !== this.base || this.inflight !== null || this.maybeSent.length > 0;
  }

  /** Unsaved text that is nowhere but on this page: closing it would lose it. */
  get atRisk(): boolean {
    return this.dirty && !this.kept;
  }

  /** The text came from the person typing. */
  change(value: string, hold = false): void {
    this.value = value;
    this.autoRetries = 0;
    this.persist();
    clearTimeout(this.timer);
    this.held = hold;
    // hold: kept at once, sent when the field is left
    if (!hold) this.timer = setTimeout(() => void this.flush(), this.d.debounceMs ?? 600);
  }

  /**
   * The server's text changed without us (a reload of the data). Taken over only when nothing of ours is waiting;
   * otherwise ours is kept and the conflict path merges later.
   */
  adopt(server: string): void {
    if (this.dirty) return;
    this.value = server;
    this.base = server;
  }

  /** On opening: a copy typed earlier that the server never confirmed comes back and is sent again. */
  recover(server: string): boolean {
    const p = readPending(this.d.store, this.d.key);
    this.value = server;
    this.base = server;
    if (!p) return false;
    // (typed back to what it was after a save that may have arrived: it still has to be sent)
    if (p.value === server && !(p.value === p.base && p.sent?.length)) {
      this.clear();
      return false;
    }
    const sent = p.sent ?? [];
    const keys = p.keys ?? [];
    const n = Math.max(sent.length, keys.length);
    this.maybeSent = Array.from({ length: n }, (_, i) => ({ text: sent[i - n + sent.length] ?? null, key: keys[i - n + keys.length] ?? null }));
    this.kept = true;
    // The server holds text this browser itself sent just before the page went away (a save that was in flight):
    // that is ours, not another writer's. Build on it instead of treating the next save as a conflict.
    this.value = p.value;
    this.base = this.maybeSent.some((s) => s.text === server) ? server : p.base;
    // the text it was typed over: when the server moved on since, the save conflicts and both are kept
    this.d.onValue(p.value);
    this.d.notify({ kind: "restored" });
    this.unsure = this.maybeSent.some((s) => s.key === null) && !this.maybeSent.some((s) => s.text === server);
    void this.flush();
    return true;
  }

  /** Save now (the person left the field, the page is hiding, or a retry). `unloading`: use a request that outlives the page. */
  async flush(unloading = false): Promise<void> {
    this.held = false;
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    if (this.asking) return;
    if (this.inflight) {
      await this.inflight;
      if ((this.value !== this.base || this.maybeSent.length) && !this.failing) return this.flush(unloading);
      return;
    }
    if (this.value === this.base && !this.maybeSent.length) {
      if (this.shownError) {
        this.shownError = this.failing = false;
        this.d.notify({ kind: "ok" });
      }
      this.clear();
      return;
    }
    if (this.unsure) {
      // sent without a key: the server cannot say whether it arrived, so its text is looked at first
      if (unloading) return;
      this.inflight = this.conflict(this.value).finally(() => (this.inflight = null));
      await this.inflight;
      if (!this.failing && !this.closed) await this.flush();
      return;
    }
    const sending = this.value;
    const base = this.base;
    const keys = this.noteSent(sending);
    this.inflight = this.attempt(sending, base, unloading, keys).finally(() => {
      this.inflight = null;
    });
    await this.inflight;
    if (unloading && this.base === base && this.value === sending) return; // it did not arrive: not again and again
    if ((this.value !== this.base || this.maybeSent.length) && !this.failing && !this.closed) await this.flush(unloading);
  }

  /** The field is on screen (again). */
  open(): void {
    this.closed = false;
  }

  /** The person gave the unsaved text up. */
  discard(): void {
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
    this.asking = this.failing = this.shownError = this.unsure = false;
    this.maybeSent = [];
    this.value = this.base;
    this.clear();
    this.d.onValue(this.base);
  }

  /** Stop timers (the field is gone). Pending text stays in storage. */
  close(): void {
    this.closed = true;
    clearTimeout(this.timer);
    clearTimeout(this.retryTimer);
  }

  private async attempt(value: string, base: string, unloading: boolean, keys: SaveKeys): Promise<void> {
    try {
      await this.d.send(value, base, unloading, keys);
    } catch (e) {
      if (errorCode(e) === "AlreadySavedError" && !unloading) return this.arrivedBefore(value);
      if (errorStatus(e) === 409 && !unloading) return this.conflict(value);
      if (unloading) return; // the copy in storage is sent again when the page is back or reopened
      this.failing = true;
      this.shownError = true;
      const status = errorStatus(e);
      const message = e instanceof Error ? e.message : "the save failed";
      this.d.notify({ kind: "error", message, retry: () => void this.retry(), status, kept: this.kept });
      // 404/422: the field cannot take the text at all (deleted, or finalized): retrying cannot help, the person decides
      const hopeless = status === 404 || status === 422;
      const cap = this.d.maxAutoRetries;
      if (!this.closed && !hopeless && (cap === undefined || this.autoRetries < cap)) {
        this.autoRetries += 1;
        const wait = Math.min((this.d.retryMs ?? 4000) * this.autoRetries, this.d.maxRetryMs ?? 60_000);
        this.retryTimer = setTimeout(() => {
          this.failing = false;
          void this.flush();
        }, wait);
      }
      return;
    }
    const wasFailing = this.shownError;
    this.shownError = false;
    this.failing = false;
    this.autoRetries = 0;
    this.base = value;
    this.maybeSent = [];
    if (this.value === value) this.clear();
    else this.persist();
    this.d.onSaved?.(value);
    if (wasFailing) this.d.notify({ kind: "ok" });
  }

  /** The server's text; undefined when it cannot be read (said, and tried again like a failed save). */
  private async readServer(): Promise<string | undefined> {
    try {
      const server = await this.d.fetchServer();
      this.failing = false;
      return server;
    } catch (e) {
      this.failing = true;
      this.shownError = true;
      this.d.notify({ kind: "error", message: e instanceof Error ? e.message : "the save failed", retry: () => void this.retry(), status: errorStatus(e), kept: this.kept });
      return undefined;
    }
  }

  /** `sent` had reached the server, only its answer was lost. What is there now is that text or a newer one. */
  private async arrivedBefore(sent: string): Promise<void> {
    const server = await this.readServer();
    if (server === undefined) return;
    if (this.value === sent) {
      const changed = server !== this.value;
      const told = this.shownError;
      this.shownError = false;
      this.value = this.base = server;
      this.maybeSent = [];
      this.clear();
      if (changed) this.d.onValue(server);
      this.d.onSaved?.(server);
      if (told) this.d.notify({ kind: "ok" });
      return;
    }
    // more was typed since: it is based on what arrived (the next send says so with that key)
    this.base = sent;
    this.persist();
  }

  private async conflict(mine: string): Promise<void> {
    const server = await this.readServer();
    if (server === undefined) return;
    if (server !== mine && server !== this.base && this.maybeSent.some((s) => s.text === server)) {
      this.base = server; // an earlier send of ours reached the server: not a conflict, build on it
      this.unsure = false;
      return;
    }
    if (server === mine) {
      this.base = server; // the other side saved the very same text
      this.maybeSent = [];
      this.unsure = false;
      if (this.value === mine) this.clear();
      return;
    }
    await this.d.quiet?.();
    const typedSince = this.value !== mine ? this.value : mine;
    const { text: merged, undone }: Merged = this.d.lines ? { text: mergeLines(this.base, server, typedSince) } : mergeFree(this.base, server, typedSince, (this.d.now ?? (() => new Date()))());
    if (!this.d.lines && this.d.ask && (!this.d.keepBoth || this.unsure || merged.length > (this.d.limit ?? Infinity))) {
      this.failing = true; // waits for the answer
      this.asking = true;
      this.d.ask(server, typedSince, {
        mine: () => {
          this.asking = this.unsure = false;
          this.base = server;
          this.maybeSent = [];
          void this.retry();
        },
        theirs: () => {
          this.asking = this.unsure = false;
          this.failing = false;
          const old = this.value;
          this.value = this.base = server;
          this.maybeSent = [];
          this.clear();
          this.d.onValue(server, old);
        },
      });
      return;
    }
    this.base = server;
    this.value = merged;
    this.maybeSent = [];
    this.unsure = false;
    if (merged === server) this.clear();
    else this.persist();
    if (merged !== typedSince) this.d.onValue(merged, typedSince);
    // said when there is something to look at: what was done on one side is not there, or a second text stands under a marker
    if (undone) this.d.notify({ kind: "conflict", undone });
    else if (!this.d.lines && merged !== server && hasCopy(merged)) this.d.notify({ kind: "conflict" });
    // the merged text is saved right after (based on what the server has): flush() loops on `value !== base`
  }

  /** Send again now (the Retry button, or the browser is back online). */
  async retry(): Promise<void> {
    this.failing = false;
    this.autoRetries = 0;
    await this.flush();
  }

  /** The browser came back online (or the tab came back): send what is waiting, if a save had failed. */
  resume(): void {
    if (this.failing && !this.closed && this.value !== this.base) void this.retry();
  }

  /** The same text again is the same save (same key), unless another one was sent in between. */
  private noteSent(v: string): SaveKeys {
    const last = this.maybeSent.at(-1);
    if (last?.text === v) last.key ??= newKey();
    else this.maybeSent.push({ text: v, key: newKey() });
    this.maybeSent = this.maybeSent.slice(-KEPT_KEYS);
    this.maybeSent.slice(0, -KEPT_TEXTS).forEach((s) => (s.text = null));
    this.persist();
    const keys = this.maybeSent.flatMap((s) => (s.key ? [s.key] : []));
    return { save_key: keys.at(-1)!, earlier_keys: keys.slice(0, -1) };
  }

  /** Its copy was taken out of the storage: try again, so that it is known whether there is one. */
  persistAgain(): void {
    if (this.dirty) this.persist();
  }

  private persist(): void {
    const copy: PendingCopy = {
      value: this.value,
      base: this.base,
      at: (this.d.now ?? (() => new Date()))().toISOString(),
      sent: this.maybeSent.flatMap((s) => (s.text === null ? [] : [s.text])),
      keys: this.maybeSent.flatMap((s) => (s.key ? [s.key] : [])),
    };
    try {
      this.d.store?.setItem(this.d.key, JSON.stringify(copy));
      this.kept = !!this.d.store;
    } catch {
      this.kept = false; // storage blocked or full: the text is on the page, and closing it asks first
    }
  }

  private clear(): void {
    try {
      this.d.store?.removeItem(this.d.key);
    } catch {
      /* ignore */
    }
  }
}
