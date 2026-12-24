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

import { askBeforeLosing } from "./unsaved";
import { applyRenames, linkRename, type Renames } from "./linkRename";
import { keepUntilStored } from "./recoveryCopy";
import { RESTORED_MESSAGE } from "./restoreGuard";

export type SaveState = "saved" | "saving" | "dirty" | "error" | "conflict" | "deleted";

export interface Changes {
  title?: string;
  body?: string;
  kind?: string;
  tags?: string[];
  /** Prompt Book pages: the star rating is saved through the same revisioned path as the text. */
  rating?: number | null;
}

export interface SendOptions {
  /** The revision these changes are based on; null = overwrite on purpose (the person chose "keep mine"). */
  baseRev: number | null;
  /** Close the version window (the next change starts a new version). */
  snapshot: boolean;
  /** The page is closing: use a request that survives it. */
  unloading: boolean;
  /** Written over text the person has not seen: the server keeps that text in History. */
  overwrite?: boolean;
  /** Why a version is kept (History shows it): sent with a snapshot. */
  reason?: string;
}

export interface SaverDeps<N extends { rev: number }> {
  send: (changes: Changes, opts: SendOptions) => Promise<N>;
  /** A save went through: put the stored note into the cache. */
  onSaved: (note: N) => void;
  /** What the server holds now, asked after a refused save. */
  stored?: () => Promise<{ rev: number; body: string; sealed?: boolean }>;
  debounceMs?: number;
  /** Delays between automatic retries (the last one repeats). */
  backoffMs?: number[];
}

/** What a person should read when a save fails. */
export function describeSaveError(e: unknown, noun: "note" | "page" | "board" = "note", secret = false): { message: string; retry: boolean; conflict: boolean; locked: boolean; deleted?: boolean } {
  const status = (e as { status?: number } | null)?.status;
  const text = e instanceof Error ? e.message : "";
  const This = `This ${noun}`;
  if (status === 409) return { message: `${This} was changed somewhere else (another tab${noun === "page" ? "" : ", pane or a link rename"}).`, retry: false, conflict: true, locked: false };
  if (status === 404) return { message: `${This} was deleted elsewhere. Your text is kept here.`, retry: false, conflict: false, locked: false, deleted: true };
  if (status === 423) return { message: `${This} is locked — unlock it and your text will be saved.`, retry: false, conflict: false, locked: true };
  if (text === RESTORED_MESSAGE) {
    const kept = secret ? `Copy your latest edits before you reload: the text of a locked ${noun} is not kept in this browser.` : `Your text is kept: reload, and it is put back, or kept as a copy if the ${noun} is a different one now.`;
    return { message: `Data was restored in another window, so this page can’t save any more. ${kept}`, retry: false, conflict: false, locked: false };
  }
  if (status === undefined) return { message: "Couldn’t reach Personal OS — your text is kept here and will be saved as soon as it is back.", retry: true, conflict: false, locked: false };
  if (status >= 500) return { message: "Personal OS had a problem saving — your text is kept and the save will be retried.", retry: true, conflict: false, locked: false };
  if (/too large/i.test(text)) return { message: `${This} is over the 2 MB limit, so it can’t be saved. Your text is kept here — cut something out.`, retry: false, conflict: false, locked: false };
  if (status === 422) return { message: `The save was refused (${text || "invalid text"}). Your text is kept here — fix that and it is saved.`, retry: false, conflict: false, locked: false };
  return { message: text || `The ${noun} could not be saved.`, retry: false, conflict: false, locked: false };
}

export class NoteSaver<N extends { rev: number }> {
  state: SaveState = "saved";
  message = "";
  /** True while an automatic retry is scheduled (a refused save, e.g. a title that is too long, is not retried by itself). */
  retrying = false;
  /** The title of the note or page, so waiting text can be named after the page was purged (kept in the outbox entry). */
  label: string | undefined;
  /** What the note held besides its text, at which revision. */
  private held: { rev: number; values: Changes } | undefined;
  private pending: Changes = {};
  private rev: number | null = null;
  /** The body being sent right now, and the last one the server is known to hold (for the reload-time outbox). */
  private sending: string | undefined;
  /** Everything (not only the body) of the save in flight: unconfirmed until the server answers. */
  private sendingChanges: Changes = {};
  private known: string | undefined;
  private mirrorTimer: ReturnType<typeof setTimeout> | undefined;
  private overwrite = false;
  private snapFirst = false;
  private snapReason: string | undefined;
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
  private savedHooks: (() => void)[] = [];
  /** Called once, when everything typed so far has really been saved (not when it is dropped). Not counted as a listener. */
  whenSaved(fn: () => void) {
    this.savedHooks.push(fn);
  }
  private locked = false;
  /** The last save was refused because the note is locked and the lock closed. */
  get refusedAsLocked() {
    return this.state === "error" && this.locked;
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
  /** Text the server has not confirmed: typed and waiting, or being sent right now (the editor must show it). */
  get unconfirmedBody(): string | undefined {
    return this.pending.body ?? this.sendingChanges.body;
  }
  /** The body the server is known to hold at the revision the saver writes on top of. */
  get knownBody(): string | undefined {
    return this.known;
  }
  get revision() {
    return this.rev;
  }
  /**
   * The stored note as loaded (or reloaded): saves are based on its revision, ``body`` being the text stored at it.
   * A sealed note (locked, and the lock closed) came without its text, so nothing is ever based on it.
   */
  setRev({ rev, body, sealed }: { rev: number; body?: string; sealed?: boolean }) {
    if (sealed) return;
    this.rev = rev;
    if (body !== undefined) this.known = body;
  }
  /** The note as it is shown: its title, kind and tags are what the next ones are typed over. */
  hold(note: { rev: number; title: string; kind?: string; tags?: string[]; rating?: number | null }) {
    this.label = note.title;
    this.held = { rev: note.rev, values: { title: note.title, kind: note.kind, tags: note.tags, rating: note.rating } };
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
    this.mirror();
    if (this.state === "saved" || this.state === "dirty") this.set("dirty");
    clearTimeout(this.debounce);
    if (this.state === "conflict" || this.state === "deleted") return;
    this.debounce = setTimeout(() => void this.run(), this.deps.debounceMs ?? 700);
  }

  /** Edits that are saved at once (a committed title, kind, tags). */
  commit(changes: Changes) {
    this.pending = { ...this.pending, ...changes };
    this.mirror();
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
  async snapshot(reason = "saved"): Promise<boolean> {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
    const first = await this.run(false);
    if (!first) return false;
    this.snapReason = reason;
    return this.run(true);
  }

  /**
   * The text now open was not read back exactly as stored (another tool's formatting): close the version window
   * right before the first edit is saved, so the original stays in History whatever the 2-minute window says.
   */
  armSnapshot(reason = "before rewrite") {
    this.snapFirst = true;
    this.firstReason = reason;
  }
  private firstReason = "before rewrite";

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
    clearTimeout(this.mirrorTimer);
    this.mirrorTimer = undefined;
    clearOutbox(this.noteId); // this tab's entry only: another tab's text is never ours to clear
  }

  dispose() {
    clearTimeout(this.debounce);
    clearTimeout(this.retryTimer);
    clearTimeout(this.mirrorTimer);
    this.mirrorTimer = undefined;
  }

  // ---------------------------------------------------------------- the outbox mirror
  /** Everything typed or sent that the server has not confirmed (later text wins), with what the server held. */
  outboxEntry(): OutboxEntry {
    const pending = { ...this.sendingChanges, ...this.pending };
    const was: Changes = {};
    if (this.held && this.held.rev === this.rev) for (const k of ["title", "kind", "tags", "rating"] as const) if (pending[k] !== undefined) Object.assign(was, { [k]: this.held.values[k] });
    return { pending, ...(Object.keys(was).length ? { was } : {}), ...this.stored, ...(this.revision !== null ? { rev: this.revision } : {}), ...(this.label ? { label: this.label } : {}), at: Date.now() };
  }
  /**
   * Keep this tab's outbox entry in step with the text that is not stored yet, a moment after each change: when the
   * tab is killed or crashes there is no "closing" event to write it, and the text must still be there next time.
   */
  private mirror() {
    if (this.mirrorTimer) return;
    this.mirrorTimer = setTimeout(() => {
      this.mirrorTimer = undefined;
      this.writeMirror();
    }, MIRROR_MS);
  }
  private writeMirror() {
    const open = this.hasPending || this.inflight > 0 || this.state === "error" || this.state === "conflict" || this.state === "deleted";
    if (open && (this.hasPending || Object.keys(this.sendingChanges).length)) writeOutbox(this.noteId, this.outboxEntry());
    else clearOutbox(this.noteId);
  }

  // ---------------------------------------------------------------- the save itself
  private run(snapshot = false, unloading = false): Promise<boolean> {
    const next = this.chain.then(() => this.attempt(snapshot, unloading));
    this.chain = next.catch(() => undefined);
    return next;
  }

  /** A refused save whose text is what the server holds anyway (another tab or a retry stored it) is no conflict. */
  private async alreadyStored(): Promise<boolean> {
    const { body, ...rest } = this.pending;
    if (!this.deps.stored || body === undefined || Object.keys(rest).length) return false;
    try {
      const now = await this.deps.stored();
      if (now.sealed || this.pending.body !== body || now.body !== body) return false;
      this.pending = {};
      this.rev = now.rev;
      this.known = body;
      this.failures = 0;
      this.retrying = false;
      return true;
    } catch {
      return false;
    }
  }

  /** Makes a rename's link changes in the editor that shows this note; its new text, or null when it cannot. */
  follower?: (renames: Renames) => string | null;

  /** Refused only because a rename rewrote links in the stored text: make the same change here and send again. */
  private async followRenamed(): Promise<boolean> {
    const only = () => Object.keys(this.pending).join() === "body";
    if (!this.deps.stored || this.known === undefined || this.rev === null || !only()) return false;
    try {
      const now = await this.deps.stored();
      const renames = !now.sealed && now.rev > this.rev && only() ? linkRename(this.known, now.body) : null;
      if (!renames) return false;
      const body = this.follower ? this.follower(renames) : applyRenames(this.pending.body!, renames);
      if (body === null) return false;
      this.pending = { body };
      this.rev = now.rev;
      this.known = now.body;
      this.mirror();
      return true;
    } catch {
      return false;
    }
  }

  private async attempt(snapshot: boolean, unloading: boolean): Promise<boolean> {
    if (this.state === "conflict" && !this.overwrite) return false;
    const changes = this.pending;
    this.pending = {};
    const bare = Object.keys(changes).length === 0;
    if (!snapshot && bare) return true;
    const reason = snapshot ? this.snapReason : undefined;
    if (snapshot) this.snapReason = undefined;
    let succeeded = false;
    this.inflight++;
    this.sending = changes.body;
    this.sendingChanges = changes;
    this.set("saving");
    try {
      const baseRev = this.overwrite ? null : this.rev;
      if (this.snapFirst && !snapshot && !bare) {
        await this.deps.send({}, { baseRev, snapshot: true, unloading, reason: this.firstReason });
        this.snapFirst = false;
      }
      const note = await this.deps.send(changes, { baseRev, snapshot, unloading, reason, ...(this.overwrite ? { overwrite: true } : {}) });
      // A bare "save a version" says nothing new about the text: only a real save moves the revision we write on top of,
      // or a newer revision would be adopted without its text ever being loaded (and then overwritten).
      if (!bare) {
        this.rev = note.rev;
        if (changes.body !== undefined) this.known = changes.body;
      }
      this.overwrite = false;
      this.failures = 0;
      this.retrying = false;
      this.deps.onSaved(note);
      this.sendingChanges = {};
      this.set(this.hasPending ? "dirty" : "saved");
      succeeded = true;
      if (!this.hasPending) clearOutbox(this.noteId);
      if (this.hasPending && !this.debounce) this.debounce = setTimeout(() => void this.run(), this.deps.debounceMs ?? 700);
      return true;
    } catch (e) {
      this.pending = { ...changes, ...this.pending }; // what was typed meanwhile is newer
      this.sendingChanges = {};
      this.mirror();
      const why = describeSaveError(e, this.noteId.startsWith("book:") ? "page" : "note", isSecretNote(this.noteId));
      this.failures++;
      this.locked = why.locked;
      if (why.conflict && (await this.alreadyStored())) {
        this.set(this.hasPending ? "dirty" : "saved");
        succeeded = true;
        if (!this.hasPending) clearOutbox(this.noteId);
        return true;
      }
      if (why.conflict && !unloading && !this.overwrite && (await this.followRenamed())) {
        this.set("dirty");
        return await this.attempt(snapshot, unloading);
      }
      if (why.conflict) this.set("conflict", why.message);
      else if (why.deleted) this.set("deleted", why.message);
      else {
        this.retrying = why.retry;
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
      if (succeeded && this.idle) this.savedHooks.splice(0).forEach((f) => f());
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
/** The outbox follows typing this long after each change (a killed tab has no "closing" moment to write it). */
export const MIRROR_MS = 300;
const OUTBOX = "ppos.note-outbox."; // + note id + "." + tab id: one entry per note and tab, so a tab only ever clears its own
const LIVE = "ppos.tab-live."; // + tab id: a heartbeat; a tab with a fresh one still holds its text in memory
const CLAIM = "ppos.outbox-claim."; // + note id + "." + tab id: "someone is already recovering this entry"
/** Fired when the text waiting for a note or page has been dealt with (put back, saved or copied); detail.id is the saver key. */
export const OUTBOX_DONE_EVENT = "ppos:outbox-done";
export const HEARTBEAT_MS = 2000;
export const LEASE_MS = 7000;
export const CLAIM_MS = 10_000;

export interface OutboxEntry {
  /** What was typed and not stored. */
  pending: Changes;
  /** The body that was being sent when the page closed (it may have been stored), and the last one known to be stored. */
  sending?: string;
  known?: string;
  /** The title, kind and tags the pending ones were typed over, as they were at `rev`. */
  was?: Changes;
  /** The revision the server was last known to hold. */
  rev?: number;
  /** The title the note or page had (so its waiting text can be named when it no longer exists). */
  label?: string;
  at: number;
}

const store = (): Storage | null => {
  try {
    return localStorage;
  } catch {
    return null;
  }
};
/** Also where `crypto.randomUUID` is missing (the app opened over plain http from another device). */
export const randomId = () => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "").slice(0, 16) : Math.random().toString(36).slice(2, 12) + Date.now().toString(36));
const stamp = (key: string): number => {
  try {
    return Number(store()?.getItem(key) ?? 0) || 0;
  } catch {
    return 0;
  }
};

const inRecovery = new Set<string>();
let tab: string | undefined;
let presenceStarted = false;
/** This tab's id: kept in sessionStorage (a reload is the same tab), replaced when another live page already uses it (a duplicated tab). */
export function tabId(): string {
  if (tab) return tab;
  let id: string | null = null;
  try {
    id = sessionStorage.getItem("ppos.tab-id");
  } catch {
    /* blocked: an id for this page load only */
  }
  if (id && Date.now() - stamp(LIVE + id) < LEASE_MS) id = null; // a live page owns it: this is a copy of that tab
  tab = id ?? randomId();
  try {
    sessionStorage.setItem("ppos.tab-id", tab);
  } catch {
    /* nothing to do */
  }
  startPresence();
  return tab;
}
/** Is that tab still there (and so still holds its own text)? */
export const tabAlive = (id: string) => Date.now() - stamp(LIVE + id) < LEASE_MS;
/** Tell other tabs this one is alive (and so still holds its own text), and that it no longer is when the page goes. */
function startPresence() {
  if (presenceStarted || typeof window === "undefined") return;
  presenceStarted = true;
  const beat = () => {
    try {
      store()?.setItem(LIVE + tab, String(Date.now()));
    } catch {
      /* nothing to do */
    }
  };
  beat();
  setInterval(beat, HEARTBEAT_MS);
  window.addEventListener("pagehide", () => {
    try {
      store()?.removeItem(LIVE + tab);
    } catch {
      /* nothing to do */
    }
  });
  window.addEventListener("pageshow", beat);
}

const keyOf = (id: string, owner: string) => `${OUTBOX}${id}.${owner}`;

/** Locked notes: their text is never written to browser storage (older entries stay until the text is saved). */
const secretNotes = new Set<string>();
/** "This note was locked", kept in this browser (the flag only, no text): still known after the note is deleted for good. */
const LOCKED_FLAG = "ppos.locked-note.";
export function wasLockedNote(id: string): boolean {
  try {
    return store()?.getItem(LOCKED_FLAG + id) === "1";
  } catch {
    return false;
  }
}
function rememberLocked(id: string, locked: boolean) {
  try {
    if (locked) store()?.setItem(LOCKED_FLAG + id, "1");
    else store()?.removeItem(LOCKED_FLAG + id);
  } catch {
    /* storage blocked */
  }
}
export function setSecretNote(id: string, locked: boolean) {
  // text typed while it was locked stays secret until it is saved, whatever a later read says (the data may be restored)
  if (!locked && secretNotes.has(id) && registry.get(id)?.unconfirmedBody !== undefined) return;
  rememberLocked(id, locked);
  if (locked) {
    // first learnt of the lock while holding unsaved text: the readable copy of it goes (the saver still has it)
    const saver = secretNotes.has(id) ? undefined : registry.get(id);
    secretNotes.add(id);
    if (saver && (saver.hasPending || saver.saving)) clearOutbox(id);
  } else secretNotes.delete(id);
}
export const isSecretNote = (id: string) => secretNotes.has(id);
export function writeOutbox(id: string, entry: OutboxEntry) {
  if (secretNotes.has(id)) return;
  try {
    store()?.setItem(keyOf(id, tabId()), JSON.stringify(entry));
  } catch {
    /* storage full or blocked: the page-close warning is the only protection left */
  }
}
/** This tab's entry for the note. */
export function readOutbox(id: string): OutboxEntry | null {
  try {
    const raw = store()?.getItem(keyOf(id, tabId()));
    return raw ? (JSON.parse(raw) as OutboxEntry) : null;
  } catch {
    return null;
  }
}
/** Remove this tab's entry for the note. Never another tab's. */
export function clearOutbox(id: string) {
  try {
    if (inRecovery.has(keyOf(id, tabId()))) return; // a locked note's old entry, kept under this key until its text is safe
    store()?.removeItem(keyOf(id, tabId()));
  } catch {
    /* nothing to do */
  }
}

/** Every outbox entry any tab (this one included) holds for a note or page, read only: nothing is claimed or removed. */
export function peekOutboxes(id: string): { key: string; entry: OutboxEntry }[] {
  const ls = store();
  if (!ls) return [];
  const prefix = `${OUTBOX}${id}.`;
  const out: { key: string; entry: OutboxEntry }[] = [];
  try {
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i) ?? "";
      if (!(key.startsWith(prefix) || key === OUTBOX + id)) continue;
      try {
        out.push({ key, entry: JSON.parse(ls.getItem(key) ?? "") as OutboxEntry });
      } catch {
        /* unreadable: left alone */
      }
    }
  } catch {
    return [];
  }
  return out.sort((a, b) => a.entry.at - b.entry.at);
}

export interface Recoverable {
  entry: OutboxEntry;
  /** The tab that wrote it. */
  owner: string;
  /** Where it is stored (a recovery already under way is not started twice). */
  key: string;
  /** The entry has been dealt with (kept as text, saved or turned into a copy): remove it and the claim. */
  done: () => void;
  /** It could not be dealt with (the copy failed): leave it where it is, for the next time the note opens. */
  release: () => void;
  /** Its text is dealt with; these are still to be asked about. Only they stay in the browser. */
  narrow: (pending: Changes) => void;
  /** Still in this browser (another window may have dealt with it). */
  kept: () => boolean;
}

/**
 * Text other tabs (closed or crashed) or an earlier load of this tab left for a note. An entry of a tab that is
 * still alive is left alone (that tab holds the text and will save it or raise a conflict itself); an entry nobody
 * else is already recovering is claimed with a short lease, so two tabs opening the note do not both replay it.
 * Entries are only ever removed through `done()`, after their text has been put somewhere safe.
 */
export function claimOutboxes(id: string, opts: { ownIsLeftover: boolean }): Recoverable[] {
  const ls = store();
  if (!ls) return [];
  const me = tabId();
  const out: Recoverable[] = [];
  const prefix = `${OUTBOX}${id}.`;
  let keys: string[] = [];
  try {
    keys = Array.from({ length: ls.length }, (_, i) => ls.key(i) ?? "").filter((k) => k.startsWith(prefix) || k === OUTBOX + id);
  } catch {
    return [];
  }
  for (const key of keys) {
    const owner = key === OUTBOX + id ? "legacy" : key.slice(prefix.length);
    if (owner === me && !opts.ownIsLeftover) continue; // this page's saver is alive and keeps it up to date
    if (owner !== me && owner !== "legacy" && Date.now() - stamp(LIVE + owner) < LEASE_MS) continue; // a live tab still has it
    let entry: OutboxEntry;
    try {
      entry = JSON.parse(ls.getItem(key) ?? "") as OutboxEntry;
    } catch {
      ls.removeItem(key);
      continue;
    }
    let at = key;
    let who = owner;
    if (owner === me && !secretNotes.has(id)) {
      // an earlier load of this tab: move it out of the slot this page's saver writes to, so new typing cannot overwrite it
      who = `${me}~${randomId()}`;
      at = keyOf(id, who);
      try {
        ls.setItem(at, JSON.stringify(entry));
        ls.removeItem(key);
      } catch {
        continue;
      }
    }
    if (inRecovery.has(at)) continue;
    const claimKey = `${CLAIM}${id}.${who}`;
    try {
      const held = JSON.parse(ls.getItem(claimKey) ?? "null") as { by: string; at: number } | null;
      if (held && held.by !== me && Date.now() - held.at < CLAIM_MS) continue; // another tab is on it
      ls.setItem(claimKey, JSON.stringify({ by: me, at: Date.now() }));
      const back = JSON.parse(ls.getItem(claimKey) ?? "null") as { by: string } | null;
      if (back?.by !== me) continue; // lost the race
    } catch {
      continue;
    }
    inRecovery.add(at);
    out.push({
      entry,
      owner: who,
      key: at,
      release: () => void inRecovery.delete(at),
      narrow: (pending) => {
        const { known: _known, sending: _sending, ...rest } = entry;
        try {
          ls.setItem(at, JSON.stringify({ ...rest, pending }));
        } catch {
          /* storage full: the whole entry stays */
        }
      },
      kept: () => {
        try {
          return ls.getItem(at) !== null;
        } catch {
          return true;
        }
      },
      done: () => {
        inRecovery.delete(at);
        try {
          ls.removeItem(at);
          ls.removeItem(claimKey);
        } catch {
          /* nothing to do */
        }
        if (typeof window !== "undefined") window.dispatchEvent(new CustomEvent(OUTBOX_DONE_EVENT, { detail: { id } })); // the start-up notice drops its row
      },
    });
  }
  return out.sort((a, b) => a.entry.at - b.entry.at);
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
    // always: the closing request below may be refused (the note moved on) and nobody sees its answer
    writeOutbox(s.noteId, s.outboxEntry());
    // a locked note has no copy in the browser to fall back on, so ask before leaving
    if (s.saving || s.state === "error" || s.state === "conflict" || s.state === "deleted" || big || isSecretNote(s.noteId)) unsafe = true;
    if (!s.saving && !big && s.state !== "conflict" && s.state !== "deleted") void s.flush(true);
  }
  return unsafe;
}

/**
 * A saver whose editor was closed keeps going until its text is stored; if the note moved on meanwhile, the text is kept
 * as a new note. The saver (and the outbox entry) are only let go once that copy is stored: when it cannot be made
 * (offline, a refused request) the text stays in the saver and in the outbox and the copy is retried.
 */
export function adopt<N extends { rev: number }>(saver: NoteSaver<N>, rescue: (unsaved: Changes, why: "conflict" | "deleted") => Promise<unknown>) {
  let busy = false;
  const check = () => {
    if (saver.listenerCount > 1) return; // an editor has it again
    if (saver.state === "conflict" || saver.state === "deleted") {
      if (busy) return;
      busy = true;
      const why = saver.state;
      writeOutbox(saver.noteId, saver.outboxEntry()); // safe in storage while the copy is being made
      void keepUntilStored({
        id: `rescue:${saver.noteId}`,
        scope: saver.noteId,
        what: why === "deleted" ? (saver.noteId.startsWith("book:") ? "a new page" : "a new note") : "a copy",
        create: () => rescue(saver.unsaved, why), // read again each time: nothing typed since is left out
        cancelled: () => saver.listenerCount > 1,
      }).then((stored) => {
        busy = false;
        if (!stored) return; // an editor took the text back
        off();
        saver.discard();
        releaseSaver(saver.noteId);
      });
    } else if (saver.idle) {
      off();
      releaseSaver(saver.noteId);
    }
  };
  const off = saver.subscribe(check);
  check();
}

// Leaving the page with text that could not be saved: ask first, and start saving whatever is pending.
let unloadHooked = false;
export function hookUnload() {
  if (unloadHooked || typeof window === "undefined") return;
  unloadHooked = true;
  askBeforeLosing(flushAllForUnload);
}
