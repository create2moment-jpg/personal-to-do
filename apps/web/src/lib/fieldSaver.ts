/**
 * Saving one free-text field (People talking points, a Review section) without ever losing what was typed.
 *
 * - Every keystroke is kept in this browser (localStorage) until the server has confirmed it. After a reload,
 *   a crash, or a failed save the text comes back and is sent again.
 * - Saves go one at a time, each based on the text the server was last known to hold (`base`). The server refuses a
 *   save based on older text (another tab or device changed it): the two texts are then KEPT, the other one first
 *   and yours below it, clearly marked. Nothing is overwritten.
 * - A failed save (offline, 503 while a restore runs, ...) says so with a toast and is retried; the text stays.
 * - The page being hidden or closed sends the pending text with a request that survives the page (keepalive).
 *
 * The pieces that depend on the browser are injected, so this is testable without one. The notes keep their own
 * saver (noteSaver.ts); this one is for plain fields.
 */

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
}

export interface FieldSaverDeps {
  /** localStorage key of the unsaved copy. */
  key: string;
  /** Send `value`, based on `base`. Throw an error with `status` 409 when `base` is no longer what the server has. */
  send: (value: string, base: string, keepalive: boolean) => Promise<unknown>;
  /** The text the server has now (to merge after a conflict). */
  fetchServer: () => Promise<string>;
  /** The text shown in the field changed on its own (merged after a conflict, or restored after a reload). */
  onValue: (value: string) => void;
  /** The server has `value` now. */
  onSaved?: (value: string) => void;
  /** Tell the person: a failure (with a retry) or a conflict that was resolved by keeping both texts. */
  notify: (event: { kind: "error"; message: string; retry: () => void; status?: number } | { kind: "conflict" } | { kind: "restored" } | { kind: "ok" }) => void;
  /**
   * For a field where two texts cannot be kept in one (a name, a title): when the server holds another one than the
   * text typed over, nothing is sent until the person has chosen.
   */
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

export function errorStatus(e: unknown): number | undefined {
  return typeof e === "object" && e !== null && "status" in e ? (e as { status?: number }).status : undefined;
}

/** The other writer's text, then yours under a clear marker. Neither is dropped. */
export function conflictCopy(server: string, mine: string, at: Date): string {
  const when = at.toLocaleString(undefined, { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });
  return `${server.replace(/\s+$/, "")}\n\n--- Conflict copy: what you typed here at ${when}, kept because this was changed elsewhere ---\n${mine}`;
}

export function readPending(store: FieldStore | null | undefined, key: string): PendingCopy | null {
  try {
    const raw = store?.getItem(key);
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<PendingCopy>;
    if (typeof p.value !== "string" || typeof p.base !== "string") return null;
    const sent = Array.isArray(p.sent) ? p.sent.filter((x): x is string => typeof x === "string") : [];
    return { value: p.value, base: p.base, at: p.at ?? "", sent };
  } catch {
    return null;
  }
}

export class FieldSaver {
  value: string;
  /** What the server last confirmed (or was last known to hold). */
  base: string;
  failing = false;
  private shownError = false;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private inflight: Promise<void> | null = null;
  private autoRetries = 0;
  private closed = false;
  /** A question is open (`ask`): nothing is sent until it is answered. */
  private asking = false;
  /** Texts sent whose outcome is unknown: the server may hold one of them already. Newest last. */
  private maybeSent: string[] = [];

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

  /** The text came from the person typing. */
  change(value: string, hold = false): void {
    this.value = value;
    this.autoRetries = 0;
    this.persist();
    clearTimeout(this.timer);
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
    this.maybeSent = p.sent ?? [];
    // The server holds text this browser itself sent just before the page went away (a save that was in flight):
    // that is ours, not another writer's. Build on it instead of treating the next save as a conflict.
    this.value = p.value;
    this.base = this.maybeSent.includes(server) ? server : p.base;
    // the text it was typed over: when the server moved on since, the save conflicts and both are kept
    this.d.onValue(p.value);
    this.d.notify({ kind: "restored" });
    void this.flush();
    return true;
  }

  /** Save now (the person left the field, the page is hiding, or a retry). `unloading`: use a request that outlives the page. */
  async flush(unloading = false): Promise<void> {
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
    const sending = this.value;
    const base = this.base;
    this.noteSent(sending);
    this.inflight = this.attempt(sending, base, unloading).finally(() => {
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
    this.asking = this.failing = this.shownError = false;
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

  private async attempt(value: string, base: string, unloading: boolean): Promise<void> {
    try {
      await this.d.send(value, base, unloading);
    } catch (e) {
      if (errorStatus(e) === 409 && !unloading) return this.conflict(value);
      if (unloading) return; // the copy in storage is sent again when the page is back or reopened
      this.failing = true;
      this.shownError = true;
      const status = errorStatus(e);
      const message = e instanceof Error ? e.message : "the save failed";
      this.d.notify({ kind: "error", message, retry: () => void this.retry(), status });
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

  private async conflict(mine: string): Promise<void> {
    let server: string;
    try {
      server = await this.d.fetchServer();
    } catch (e) {
      this.failing = true;
      this.d.notify({ kind: "error", message: e instanceof Error ? e.message : "the save failed", retry: () => void this.retry() });
      return;
    }
    this.failing = false;
    if (server !== mine && this.maybeSent.includes(server)) {
      this.base = server; // an earlier send of ours reached the server: not a conflict, build on it
      return;
    }
    if (server === mine) {
      this.base = server; // the other side saved the very same text
      this.maybeSent = [];
      if (this.value === mine) this.clear();
      return;
    }
    const typedSince = this.value !== mine ? this.value : mine;
    if (this.d.ask) {
      this.failing = true; // waits for the answer
      this.asking = true;
      this.d.ask(server, typedSince, {
        mine: () => {
          this.asking = false;
          this.base = server;
          this.maybeSent = [];
          void this.retry();
        },
        theirs: () => {
          this.asking = false;
          this.failing = false;
          this.value = this.base = server;
          this.maybeSent = [];
          this.clear();
          this.d.onValue(server);
        },
      });
      return;
    }
    const merged = conflictCopy(server, typedSince, (this.d.now ?? (() => new Date()))());
    this.base = server;
    this.value = merged;
    this.persist();
    this.d.onValue(merged);
    this.d.notify({ kind: "conflict" });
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

  private noteSent(v: string): void {
    this.maybeSent = [...this.maybeSent.filter((x) => x !== v), v].slice(-4);
    this.persist();
  }

  private persist(): void {
    try {
      this.d.store?.setItem(this.d.key, JSON.stringify({ value: this.value, base: this.base, at: (this.d.now ?? (() => new Date()))().toISOString(), sent: this.maybeSent } satisfies PendingCopy));
    } catch {
      /* storage blocked or full: the text is still on screen and the server gets it */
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
