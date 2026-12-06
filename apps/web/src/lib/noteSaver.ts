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

export type SaveState = "saved" | "saving" | "dirty" | "error" | "conflict" | "deleted";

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
export function describeSaveError(e: unknown): { message: string; retry: boolean; conflict: boolean; locked: boolean; deleted?: boolean } {
  const status = (e as { status?: number } | null)?.status;
  const text = e instanceof Error ? e.message : "";
  if (status === 409) return { message: "This note was changed somewhere else (another tab, pane or a link rename).", retry: false, conflict: true, locked: false };
  if (status === 404) return { message: "This note was deleted elsewhere. Your text is kept here.", retry: false, conflict: false, locked: false, deleted: true };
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
  /** The body being sent right now, and the last one the server is known to hold (for the reload-time outbox). */
  private sending: string | undefined;
  private known: string | undefined;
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
  /** The stored revision as loaded (or reloaded): saves are based on it. ``body`` is the text stored at that revision. */
  setRev(rev: number, body?: string) {
    this.rev = rev;
    if (body !== undefined) this.known = body;
  }
  /** What the server holds / is being sent, for an outbox entry. */
  get stored() {
    return { known: this.known, sending: this.sending };
  }
  get saving() {
    return this.inflight > 0;
  }

  // ---------------------------------------------------------------- queueing
  /** Body (or other) edits: saved shortly after typing stops. */
  queue(changes: Changes) {
    this.pending = { ...this.pending, ...changes };
    if (this.state === "saved" || this.state === "dirty") this.set("dirty");
    clearTimeout(this.debounce);
    if (this.state === "conflict" || this.state === "deleted") return;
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

  /** The note is back (restored from the trash): save what was typed on top of it. */
  async resume(rev?: number) {
    if (rev !== undefined) this.rev = rev;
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
    clearOutbox(this.noteId);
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
    const bare = Object.keys(changes).length === 0;
    if (!snapshot && bare) return true;
    this.inflight++;
    this.sending = changes.body;
    this.set("saving");
    try {
      const baseRev = this.overwrite ? null : this.rev;
      if (this.snapFirst && !snapshot && !bare) {
        await this.deps.send({}, { baseRev, snapshot: true, unloading });
        this.snapFirst = false;
      }
      const note = await this.deps.send(changes, { baseRev, snapshot, unloading });
      // A bare "save a version" says nothing new about the text: only a real save moves the revision we write on top of,
      // or a newer revision would be adopted without its text ever being loaded (and then overwritten).
      if (!bare) {
        this.rev = note.rev;
        if (changes.body !== undefined) this.known = changes.body;
      }
      this.overwrite = false;
      this.failures = 0;
      this.deps.onSaved(note);
      this.set(this.hasPending ? "dirty" : "saved");
      if (!this.hasPending) clearOutbox(this.noteId);
      if (this.hasPending && !this.debounce) this.debounce = setTimeout(() => void this.run(), this.deps.debounceMs ?? 700);
      return true;
    } catch (e) {
      this.pending = { ...changes, ...this.pending }; // what was typed meanwhile is newer
      const why = describeSaveError(e);
      this.failures++;
      if (why.conflict) this.set("conflict", why.message);
      else if (why.deleted) this.set("deleted", why.message);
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
      if (!this.inflight) this.sending = undefined;
    }
  }
}

/**
 * Should the editor take the server's text? Only when the server revision is NEWER than the one the editor has
 * (a slow answer that was read before our own save carries older text) and nothing typed here is unsaved.
 */
export function followServer(serverRev: number, saver: { revision: number | null; idle: boolean }, titleDraft: boolean): boolean {
  return saver.revision !== null && serverRev > saver.revision && saver.idle && !titleDraft;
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

// ---------------------------------------------------------------- the outbox: text that was typed but not stored when the page closed

/** Bodies over this size are not sent with a closing page (a `keepalive` request is limited to 64 KB). */
export const KEEPALIVE_LIMIT = 60_000;
const OUTBOX = "ppos.note-outbox.";

export interface OutboxEntry {
  /** What was typed and not stored. */
  pending: Changes;
  /** The body that was being sent when the page closed (it may have been stored), and the last one known to be stored. */
  sending?: string;
  known?: string;
  at: number;
}

export function writeOutbox(id: string, entry: OutboxEntry) {
  try {
    localStorage.setItem(OUTBOX + id, JSON.stringify(entry));
  } catch {
    /* storage full or blocked: the page-close warning is the only protection left */
  }
}
export function readOutbox(id: string): OutboxEntry | null {
  try {
    const raw = localStorage.getItem(OUTBOX + id);
    return raw ? (JSON.parse(raw) as OutboxEntry) : null;
  } catch {
    return null;
  }
}
export function clearOutbox(id: string) {
  try {
    localStorage.removeItem(OUTBOX + id);
  } catch {
    /* nothing to do */
  }
}

/** True when the text in an outbox entry may still be unsaved (not equal to what the server holds). */
export const sameText = (a: string | undefined, b: string | undefined) => a !== undefined && b !== undefined && a.trimEnd() === b.trimEnd();

/**
 * Leaving the page. Whatever is typed and not stored is also written to the outbox (restored next time the note
 * opens), small notes with nothing in flight are sent right away with a request that survives the page, and the
 * browser asks first (true) whenever something could be lost: a save in flight with more text behind it, a failed
 * or refused save, a note deleted elsewhere, or a body too big for a closing request.
 */
export function flushAllForUnload(): boolean {
  let unsafe = false;
  for (const s of registry.values()) {
    const open = s.hasPending || s.saving || s.state === "error" || s.state === "conflict" || s.state === "deleted";
    if (!open) continue;
    const big = (s.unsaved.body?.length ?? 0) > KEEPALIVE_LIMIT;
    if (s.hasPending || s.state === "error" || s.state === "conflict" || s.state === "deleted") writeOutbox(s.noteId, { pending: s.unsaved, ...s.stored, at: Date.now() });
    if (s.saving || s.state === "error" || s.state === "conflict" || s.state === "deleted" || big) unsafe = true;
    if (!s.saving && !big && s.state !== "conflict" && s.state !== "deleted") void s.flush(true);
  }
  return unsafe;
}
