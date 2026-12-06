/**
 * Saving one note without ever losing what was typed.
 *
 * - Saves go one at a time, in order, each based on the revision the previous one returned. The server refuses a
 *   save based on an older revision (the note was changed in another tab or pane, or by a link rename): that is a
 *   "conflict", never an overwrite.
 * - A failed save keeps the text and retries with a growing delay; the state says so ("error") until it works.
 * - The title is only saved when it is committed (blur, Enter), so a rename rewrites links once, from the original
 *   title to the final one, never through the half-typed ones in between.
 */

export type SaveState = "saved" | "saving" | "dirty" | "error" | "conflict";

export interface Changes {
  title?: string;
  body?: string;
  kind?: string;
  tags?: string[];
}

export interface SendOptions {
  /** The revision these changes are based on; null = overwrite on purpose (the person chose "keep mine"). */
  baseRev: number | null;
  /** Close the version window (the next change starts a new version). */
  snapshot: boolean;
  /** The page is closing: use a request that survives it. */
  unloading: boolean;
}

export interface SaverDeps<N extends { rev: number }> {
  send: (changes: Changes, opts: SendOptions) => Promise<N>;
  /** A save went through: put the stored note into the cache. */
  onSaved: (note: N) => void;
  debounceMs?: number;
  /** Delays between automatic retries (the last one repeats). */
  backoffMs?: number[];
}

/** What a person should read when a save fails. */
export function describeSaveError(e: unknown): { message: string; retry: boolean; conflict: boolean; locked: boolean } {
  const status = (e as { status?: number } | null)?.status;
  const text = e instanceof Error ? e.message : "";
  if (status === 409) return { message: "This note was changed somewhere else (another tab, pane or a link rename).", retry: false, conflict: true, locked: false };
  if (status === 423) return { message: "This note is locked — unlock it and your text will be saved.", retry: false, conflict: false, locked: true };
  if (status === undefined) return { message: "Couldn’t reach Personal OS — your text is kept here and will be saved as soon as it is back.", retry: true, conflict: false, locked: false };
  if (status >= 500) return { message: "Personal OS had a problem saving — your text is kept and the save will be retried.", retry: true, conflict: false, locked: false };
  if (/too large/i.test(text)) return { message: "This note is over the 2 MB limit, so it can’t be saved. Your text is kept here — cut something out.", retry: false, conflict: false, locked: false };
  return { message: text || "The note could not be saved.", retry: false, conflict: false, locked: false };
}

export class NoteSaver<N extends { rev: number }> {
  state: SaveState = "saved";
  message = "";
  private pending: Changes = {};
  private rev: number | null = null;
  private overwrite = false;
  private snapFirst = false;
  private chain: Promise<unknown> = Promise.resolve();
  private inflight = 0;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private retryTimer: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private listeners = new Set<() => void>();

  constructor(
    readonly noteId: string,
    private deps: SaverDeps<N>,
  ) {}

  // ---------------------------------------------------------------- observing
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  get listenerCount() {
    return this.listeners.size;
  }
  private set(state: SaveState, message = "") {
    if (this.state === state && this.message === message) return;
    this.state = state;
    this.message = message;
    this.listeners.forEach((f) => f());
  }

  // ---------------------------------------------------------------- what the saver knows
  /** Nothing typed that is not saved, nothing being saved. */
  get idle() {
    return this.inflight === 0 && !this.hasPending && this.state === "saved";
  }
  get hasPending() {
    return Object.keys(this.pending).length > 0;
  }
  /** Unsaved text, e.g. to keep it when the person leaves. */
  get unsaved(): Changes {
    return { ...this.pending };
  }
  get revision() {
    return this.rev;
  }
  /** The stored revision as loaded (or reloaded): saves are based on it. */
  setRev(rev: number) {
    this.rev = rev;
  }

  // ---------------------------------------------------------------- queueing
  /** Body (or other) edits: saved shortly after typing stops. */
  queue(changes: Changes) {
    this.pending = { ...this.pending, ...changes };
    if (this.state === "saved" || this.state === "dirty") this.set("dirty");
    clearTimeout(this.debounce);
    if (this.state === "conflict") return;
    this.debounce = setTimeout(() => void this.run(), this.deps.debounceMs ?? 700);
  }

  /** Edits that are saved at once (a committed title, kind, tags). */
  commit(changes: Changes) {
    this.pending = { ...this.pending, ...changes };
    if (this.state === "saved") this.set("dirty");
    return this.flush();
  }

  /** Save what is pending now. True when nothing is left unsaved. */
  async flush(unloading = false): Promise<boolean> {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
    await this.run(false, unloading);
    return !this.hasPending && this.state === "saved";
  }

  /** "Save a version": close the version window so the text saved so far stays as its own version. */
  async snapshot(): Promise<boolean> {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
    const first = await this.run(false);
    if (!first) return false;
    return this.run(true);
  }

  /**
   * The text now open was not read back exactly as stored (another tool's formatting): close the version window
   * right before the first edit is saved, so the original stays in History whatever the 2-minute window says.
   */
  armSnapshot() {
    this.snapFirst = true;
  }

  retryNow() {
    return this.flush();
  }

  // ---------------------------------------------------------------- conflicts
  /** "Keep mine": send the unsaved text over whatever is stored now. */
  async overwriteWithMine() {
    this.overwrite = true;
    this.set("dirty");
    return this.flush();
  }

  /** "Load theirs": drop unsaved text (the caller reloads the stored note and calls setRev). */
  discard() {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
    this.pending = {};
    this.overwrite = false;
    this.failures = 0;
    this.set("saved");
  }

  dispose() {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
  }

  // ---------------------------------------------------------------- the save itself
  private run(snapshot = false, unloading = false): Promise<boolean> {
    const next = this.chain.then(() => this.attempt(snapshot, unloading));
    this.chain = next.catch(() => undefined);
    return next;
  }

  private async attempt(snapshot: boolean, unloading: boolean): Promise<boolean> {
    if (this.state === "conflict" && !this.overwrite) return false;
    const changes = this.pending;
    this.pending = {};
    if (!snapshot && Object.keys(changes).length === 0) return true;
    this.inflight++;
    this.set("saving");
    try {
      const baseRev = this.overwrite ? null : this.rev;
      if (this.snapFirst && !snapshot && Object.keys(changes).length) {
        await this.deps.send({}, { baseRev: null, snapshot: true, unloading });
        this.snapFirst = false;
      }
      const note = await this.deps.send(changes, { baseRev, snapshot, unloading });
      this.rev = note.rev;
      this.overwrite = false;
      this.failures = 0;
      this.deps.onSaved(note);
      this.set(this.hasPending ? "dirty" : "saved");
      if (this.hasPending && !this.debounce) this.debounce = setTimeout(() => void this.run(), this.deps.debounceMs ?? 700);
      return true;
    } catch (e) {
      this.pending = { ...changes, ...this.pending }; // what was typed meanwhile is newer
      const why = describeSaveError(e);
      this.failures++;
      if (why.conflict) this.set("conflict", why.message);
      else {
        this.set("error", why.message);
        if (why.retry) {
          const steps = this.deps.backoffMs ?? [1000, 2000, 5000, 10_000, 30_000];
          clearTimeout(this.retryTimer);
          this.retryTimer = setTimeout(() => void this.run(), steps[Math.min(this.failures - 1, steps.length - 1)]);
        }
      }
      return false;
    } finally {
      this.inflight--;
    }
  }
}

// ---------------------------------------------------------------- one saver per note, alive until its text is safe

const registry = new Map<string, NoteSaver<{ rev: number }>>();

export function saverFor<N extends { rev: number }>(id: string, make: () => NoteSaver<N>): NoteSaver<N> {
  let s = registry.get(id) as NoteSaver<N> | undefined;
  if (!s) {
    s = make();
    registry.set(id, s as unknown as NoteSaver<{ rev: number }>);
  }
  return s;
}

/** Forget a saver once everything it held is saved and nobody watches it. */
export function releaseSaver(id: string) {
  const s = registry.get(id);
  if (s && s.idle && s.listenerCount === 0) {
    s.dispose();
    registry.delete(id);
  }
}

export const allSavers = () => [...registry.values()];

/** Leaving the page: start saving what is pending; true when something could not be saved (the browser then asks). */
export function flushAllForUnload(): boolean {
  let unsafe = false;
  for (const s of registry.values()) {
    if (s.hasPending || s.state === "error" || s.state === "conflict" || s.state === "saving") {
      unsafe = unsafe || s.state === "error" || s.state === "conflict";
      void s.flush(true);
    }
  }
  return unsafe;
}
