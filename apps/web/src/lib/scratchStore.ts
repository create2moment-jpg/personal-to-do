/**
 * The Scratchpad's memory: what is typed is never lost.
 *
 * - Every change goes to localStorage at once (one record per pad AND per window, so two windows never write over
 *   each other's unsaved text), and to the server a moment later. On load all windows' records are merged: drafts
 *   of one pad that differ become separate pads.
 * - One request at a time, in the order the pads were changed. A failed request keeps the text, says "Offline" and
 *   retries with a growing delay (and at once when the browser says it is back online or the page is shown again).
 *   A pad the server keeps refusing with 5xx waits on its own; the other pads are still saved.
 * - A save names the revision (and its stamp) it is based on. If another window saved first, or an older backup was
 *   restored, the server refuses it and sends its copy: the text of THIS window is kept in a new pad
 *   "... (other window)" and the pad shows what the server holds, so nothing is ever overwritten. A pad nobody here
 *   touched is simply refreshed from the server.
 * - Every answer that carries a pad is compared with what this window holds before its revision is taken over.
 * - Closing a tab archives the pad (Undo reopens it). Only a pad that never held a character just goes.
 * - If localStorage is full or blocked the server still gets every change; the status says the text is not kept
 *   on this computer, and leaving the page asks first.
 */

import { isRestored, isRestoredError } from "./restoreGuard";
import { type PadWhere, type ScratchApi, ScratchHttpError, type ServerPad } from "./scratchApi";
import { padLabel } from "./scratchClean";

export type PadState = "open" | "archived" | "deleted";

interface Sent {
  body: string;
  title: string;
}

export interface LocalPad {
  id: string;
  title: string;
  body: string;
  position: number;
  /** The server's revision this copy is based on; 0 = the server has not got this pad yet. */
  rev: number;
  /** The text and title the server holds at `rev`. Unsaved = different from these. */
  baseBody: string;
  baseTitle: string;
  /** The server's `updated_at` at that revision: tells two histories apart when a restored backup reuses a number. */
  baseStamp: string;
  serverPosition: number | null;
  /** Where the person wants it, and what the server has. */
  state: PadState;
  syncedState: PadState;
  /** When the first unsaved change was made (orders the saves). */
  dirtyAt: number | null;
  /** The server's restore count when this copy was last in step with it (-1 = not known). */
  epoch: number;
  /** The texts of the last requests whose answer never arrived: if the server holds exactly one, that save worked. */
  sent?: Sent[];
  /** The request now travelling (stored as one of `sent`). */
  attempt?: Sent;
  /** A refusal that retrying cannot fix (too large ...), shown until the next edit. */
  error?: string;
  /** When this window last changed the pad (not stored): an older answer from the server must not judge it. */
  chg: number;
  /** This window has typed in the pad (not stored): otherwise it follows other windows' newer drafts. */
  edited?: boolean;
  /** What the page knows this text box by (not stored): it follows the person's text when the pad gets a new id. */
  key?: string;
  /** Change counter of the text in this window, and its value before the last change (not stored). */
  ver?: number;
  prevVer?: number;
  /** Trouble with this pad only (the server answered 5xx): when to try again. Never stored. */
  fails?: number;
  retryAt?: number;
}

export interface PadView {
  id: string;
  /** Stays the same when the pad's id changes under the person's hands: what the text box is keyed on. */
  key: string;
  title: string;
  body: string;
  label: string;
  rev: number;
}

export type SaveStatus = "saved" | "saving" | "offline" | "error";

export interface Snapshot {
  pads: PadView[];
  activeId: string;
  status: SaveStatus;
  message: string;
  /** False when this browser would not keep text that is not saved on the server yet (storage full or blocked). */
  localOk: boolean;
  loaded: boolean;
}

export type Notice = { kind: "conflict"; from: string; copyId: string };

/** A clean-up the person ran. Undoable by pad id for as long as the page lives, whatever tab or panel is showing. */
export interface EditRecord {
  id: number;
  padId: string;
  start: number;
  before: string;
  after: string;
  /** Where it was written, the pad's change counter right after it and right before it. */
  origStart: number;
  ver: number;
  prevVer: number;
  /** Something changed inside what it wrote. */
  broken: boolean;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
  key(index: number): string | null;
  readonly length: number;
}

export interface StoreDeps {
  api: ScratchApi;
  storage?: StorageLike | null;
  now?: () => number;
  newId?: () => string;
  prefix?: string;
  /** Names this window in its stored records (random by default). */
  windowId?: string;
  debounceMs?: number;
  backoffMs?: number[];
}

const KEEPALIVE_MAX = 60_000; // all requests that outlive the page together are limited to 64 KB
const EDIT_MEMORY = 30;
const BIG_BODY = 100_000; // a pad this long is written to this browser after a short pause, not on every key
const BIG_PAUSE_MS = 150;
const LOCAL_MAX_WAIT_MS = 1000; // steady typing is written to this browser at least this often
const SERVER_MAX_WAIT_MS = 5000; // and sent to the server at least this often
const utf8 = (s: string) => new TextEncoder().encode(s).length;

export function makeId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

/**
 * The part of `old` a change replaced, as [from, to). Where the text repeats, several places explain the same
 * change: the cursor after the change settles it, else the range covers all of them.
 */
function changedRange(old: string, next: string, caret?: number): { from: number; to: number } {
  const min = Math.min(old.length, next.length);
  let pre = 0;
  while (pre < min && old.charCodeAt(pre) === next.charCodeAt(pre)) pre++;
  let suf = 0;
  while (suf < min && old.charCodeAt(old.length - 1 - suf) === next.charCodeAt(next.length - 1 - suf)) suf++;
  if (pre + suf < min) return { from: pre, to: old.length - suf };
  const removed = Math.max(0, old.length - next.length);
  const added = Math.max(0, next.length - old.length);
  const lo = min - suf;
  if (caret !== undefined && caret - added >= lo && caret - added <= pre) return { from: caret - added, to: caret - added + removed };
  return { from: lo, to: pre + removed };
}

/** Two stamps name the same moment, whatever their spelling ("...Z" or "...+00:00"). */
export function sameStamp(a: string, b: string): boolean {
  if (a === b) return true;
  const x = Date.parse(a);
  return Number.isFinite(x) && x === Date.parse(b);
}
const COPY_TAG = " (other window)";
/** The same text and title. The title of a copy made for another window is only a label, so it does not count. */
const sameText = (a: { body: string; title: string }, b: { body: string; title: string }) =>
  a.body === b.body && (a.title === b.title || a.title.endsWith(COPY_TAG) || b.title.endsWith(COPY_TAG));
/** The last few texts sent without an answer, `t` as the newest. */
const withSent = (sent: Sent[] | undefined, t: Sent): Sent[] => [...(sent ?? []).filter((x) => x.body !== t.body || x.title !== t.title), t].slice(-4);
const isBlank = (p: LocalPad) => p.body === "" && p.title === "";
const textDirty = (p: LocalPad) => p.body !== p.baseBody || p.title !== p.baseTitle;
/** Text the server does not hold yet (a new pad counts when it has any). */
const unsentText = (p: LocalPad) => (p.rev === 0 ? !isBlank(p) : textDirty(p));
const positionDirty = (p: LocalPad) => p.serverPosition !== null && p.position !== p.serverPosition;

export class ScratchStore {
  private pads = new Map<string, LocalPad>();
  private active = "";
  private offline = false;
  private localBad = new Set<string>();
  private placeholder: string | null = null;
  private listed = false;
  private edits = new Map<number, EditRecord>();
  private editSeq = 0;
  private verClock = 0;
  private keySeq = 0;
  private popped: EditRecord | null = null; // the record the last change took back
  private loaded = false;
  private dead = false;
  private tick = 0;
  private gone = new Map<string, number>();
  private lazy = new Set<string>();
  private lazyTimer: ReturnType<typeof setTimeout> | undefined;
  private lazySince: number | null = null; // the first key not yet written to this browser
  private saveSince: number | null = null; // the first key not yet given to the saver
  private epoch = -1;
  /** Records of other windows (key -> pad), until what they hold is safe in this window's own records or saved. */
  private foreign = new Map<string, LocalPad>();
  private stored = new Set<string>();
  private pumping = false;
  private inflight: string | null = null;
  private debounce: ReturnType<typeof setTimeout> | undefined;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private failures = 0;
  private listeners = new Set<() => void>();
  private noticeListeners = new Set<(n: Notice) => void>();
  private snap: Snapshot;
  private readonly api: ScratchApi;
  private readonly storage: StorageLike | null;
  private readonly now: () => number;
  private readonly newId: () => string;
  private readonly prefix: string;
  private readonly win: string;
  private readonly debounceMs: number;
  private readonly backoff: number[];

  constructor(deps: StoreDeps) {
    this.api = deps.api;
    this.storage = deps.storage === undefined ? safeLocalStorage() : deps.storage;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? makeId;
    this.prefix = deps.prefix ?? "ppos.scratch.";
    this.win = deps.windowId ?? "w" + makeId().replace(/[^A-Za-z0-9]/g, "").slice(0, 10);
    this.debounceMs = deps.debounceMs ?? 400;
    this.backoff = deps.backoffMs ?? [1000, 2000, 4000, 8000, 10000];
    this.snap = this.build();
    this.loadLocal();
  }

  // ------------------------------------------------------------------ observing
  subscribe = (fn: () => void) => {
    this.listeners.add(fn);
    return () => void this.listeners.delete(fn);
  };
  getSnapshot = () => this.snap;
  onNotice(fn: (n: Notice) => void) {
    this.noticeListeners.add(fn);
    return () => void this.noticeListeners.delete(fn);
  }
  private emit() {
    const open = this.openPads();
    if (!open.some((p) => p.id === this.active)) this.active = open[0]?.id ?? "";
    this.snap = this.build();
    this.listeners.forEach((f) => f());
  }

  private openPads(): LocalPad[] {
    return [...this.pads.values()].filter((p) => p.state === "open").sort((a, b) => a.position - b.position || (a.id < b.id ? -1 : 1));
  }

  /** False while some text that only this browser could still lose is not kept here (storage full or blocked). */
  private get localOk(): boolean {
    for (const id of this.localBad) {
      const p = this.pads.get(id);
      if (p && unsentText(p)) return false;
    }
    return true;
  }

  /** Text is neither saved on the server nor kept on this computer: closing the page would lose it. */
  /** Nothing typed that the server does not have. */
  get allSaved(): boolean {
    return [...this.pads.values()].every((p) => p.state === "deleted" || !unsentText(p));
  }

  get atRisk(): boolean {
    return !this.localOk;
  }

  private status(): { status: SaveStatus; message: string } {
    const all = [...this.pads.values()];
    const err = all.find((p) => p.error);
    if (err) return { status: "error", message: err.error! };
    const pending = all.some((p) => this.needsWork(p) || p.id === this.inflight);
    if (!pending) return { status: "saved", message: "" };
    if (this.offline && isRestored()) return { status: "error", message: "Data was restored in another window, so this page can’t save any more. Your text is kept: reload." };
    if (this.offline) return { status: "offline", message: "Offline: your text is kept and will be saved when Personal OS is back." };
    if (all.some((p) => p.retryAt !== undefined && this.needsWork(p))) return { status: "offline", message: "One pad could not be saved yet. Its text is kept, and Personal OS tries again." };
    return { status: "saving", message: "" };
  }

  private build(): Snapshot {
    const open = this.openPads();
    const { status, message } = this.status();
    const active = open.find((p) => p.id === this.active)?.id ?? open[0]?.id ?? "";
    return {
      pads: open.map((p) => ({ id: p.id, key: p.key ?? p.id, title: p.title, body: p.body, label: padLabel(p.title, p.body, 60), rev: p.rev })),
      activeId: active,
      status,
      message,
      localOk: this.localOk,
      loaded: this.loaded,
    };
  }

  // ------------------------------------------------------------------ local copy
  /** One record per pad and window: a window only ever writes or removes its own, never another window's. */
  private key(id: string) {
    return `${this.prefix}pad.${id}.${this.win}`;
  }

  /** This window is gone (a crash, in tests): it neither sends nor writes any more. */
  dispose() {
    this.dead = true;
    clearTimeout(this.lazyTimer);
    clearTimeout(this.debounce);
    clearTimeout(this.retry);
  }

  private write(key: string, value: string): boolean {
    if (!this.storage || this.dead) return false;
    try {
      this.storage.setItem(key, value);
      return true;
    } catch {
      return false; // full or blocked: the server still gets every change
    }
  }

  /** What another window's record holds right now (the copy kept here may be older). */
  private readForeign(key: string): LocalPad | null {
    try {
      const r = parsePad(this.storage?.getItem(key) ?? null);
      if (r) this.foreign.set(key, r);
      return r;
    } catch {
      return null;
    }
  }

  /** Take a pad out of memory, noting when: a server list older than this must not bring it back. */
  private forget(id: string) {
    this.pads.delete(id);
    this.gone.set(id, ++this.tick);
  }

  private persist(p: LocalPad) {
    p.chg = ++this.tick;
    if (this.dead) return;
    this.lazy.delete(p.id);
    // the saved copy is only stored a second time while there are unsaved changes (it can be 1 MB)
    // what is on its way counts as sent: if this page closes before the answer, the next one knows its own text on the server
    const onWay = p.attempt && (p.attempt.body !== p.body || p.attempt.title !== p.title) ? p.attempt : undefined;
    const sent = onWay ? withSent(p.sent, onWay) : p.sent;
    const rec = { ...p, sent, baseBody: p.baseBody === p.body ? null : p.baseBody, fails: undefined, retryAt: undefined, attempt: undefined, chg: undefined, edited: undefined, key: undefined, ver: undefined, prevVer: undefined };
    const key = this.key(p.id);
    let ok = this.write(key, JSON.stringify(rec));
    if (!ok) {
      this.dropCleanRecords(p.id); // copies of what the server holds can always be read again
      ok = this.write(key, JSON.stringify(rec));
    }
    if (!ok && p.baseBody !== p.body) ok = this.write(key, JSON.stringify({ ...rec, baseBody: undefined, sent: undefined })); // smaller: without the saved text
    if (ok) {
      this.localBad.delete(p.id);
      this.stored.add(p.id);
      return;
    }
    this.localBad.add(p.id); // the older record stays where it is: it is the last good draft
  }

  /** Make room: remove the records of pads that need nothing from this browser (saved text), here and in other windows. */
  private dropCleanRecords(except: string) {
    const st = this.storage;
    if (!st || this.dead) return;
    for (const [id, p] of this.pads) {
      if (id === except || unsentText(p) || p.state !== "open" || !this.stored.has(id)) continue;
      try {
        st.removeItem(this.key(id));
        this.stored.delete(id);
      } catch {
        /* nothing to do */
      }
    }
    for (const [key, cached] of [...this.foreign]) {
      const r = this.readForeign(key) ?? cached;
      if (r.id === except || unsentText(r)) continue;
      try {
        st.removeItem(key);
        this.foreign.delete(key);
      } catch {
        /* nothing to do */
      }
    }
  }

  /** Writing 1 MB on every key is slow: a big pad is written after a short pause, and at once on blur or hide. */
  private persistLater(p: LocalPad) {
    this.lazy.add(p.id);
    this.lazySince ??= this.now();
    clearTimeout(this.lazyTimer);
    this.lazyTimer = setTimeout(() => this.flushLocal(), this.pause(BIG_PAUSE_MS, this.lazySince, LOCAL_MAX_WAIT_MS));
  }

  /** Wait for a pause in the typing, but never longer than `max` after the first key. */
  private pause(ms: number, since: number, max: number): number {
    return Math.max(0, Math.min(ms, since + max - this.now()));
  }

  /** Write the pads that wait for their pause now (the text box lost the focus, or the page is going). */
  flushLocal() {
    clearTimeout(this.lazyTimer);
    this.lazySince = null;
    for (const id of [...this.lazy]) {
      const p = this.pads.get(id);
      if (p) this.persist(p);
    }
    this.lazy.clear();
  }

  private unpersist(id: string) {
    this.lazy.delete(id);
    this.localBad.delete(id);
    this.stored.delete(id);
    if (this.dead) return;
    try {
      this.storage?.removeItem(this.key(id));
    } catch {
      /* nothing to do */
    }
  }

  private persistActive() {
    this.write(`${this.prefix}active`, this.active);
  }

  /**
   * Every record of every window (and the old one-slot format) is read. Per pad the oldest unsaved draft carries
   * the pad on; further drafts that differ become pads of their own. Records are then re-written under this
   * window's name and the old ones removed, so nothing is merged twice.
   */
  private loadLocal() {
    const s = this.storage;
    const found = new Map<string, { pad: LocalPad; key: string }[]>();
    try {
      if (s) {
        const head = this.prefix + "pad.";
        const keys: string[] = [];
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (k?.startsWith(head)) keys.push(k);
        }
        for (const k of keys) {
          const pad = parsePad(s.getItem(k));
          if (!pad) continue;
          if (!found.has(pad.id)) found.set(pad.id, []);
          found.get(pad.id)!.push({ pad, key: k });
        }
        this.active = s.getItem(`${this.prefix}active`) ?? "";
      }
    } catch {
      /* unreadable: start from the server */
    }
    const extra: LocalPad[] = [];
    for (const [id, list] of found) {
      const ordered = [...list].sort((a, b) => {
        const da = unsentText(a.pad);
        const db = unsentText(b.pad);
        if (da !== db) return da ? -1 : 1; // unsaved drafts first
        if (da) return (a.pad.dirtyAt ?? 0) - (b.pad.dirtyAt ?? 0) || (a.key < b.key ? -1 : 1);
        return b.pad.rev - a.pad.rev || (a.key < b.key ? -1 : 1); // otherwise the newest saved copy
      });
      const main = ordered[0]!.pad;
      this.pads.set(id, main);
      for (const { pad, key } of ordered) {
        if (key !== this.key(id)) this.foreign.set(key, pad);
        if (pad === main || !unsentText(pad)) continue;
        if (pad.body === main.body && pad.title === main.title) continue;
        if (extra.some((x) => sameText(x, pad))) continue;
        extra.push(pad);
      }
    }
    for (const id of found.keys()) this.persist(this.pads.get(id)!);
    for (const pad of extra) {
      if ([...this.pads.values()].some((q) => sameText(q, pad) && !isBlank(q))) continue; // already carried by a pad
      const from = padLabel(pad.title, pad.body, 24);
      const copy = this.addLocal(pad.body, `${from} (other window)`);
      copy.state = pad.state === "open" ? "open" : "archived";
      copy.position = pad.position + 0.01;
      copy.dirtyAt = pad.dirtyAt ?? this.now();
      this.persist(copy);
    }
    this.prune();
    if (this.openPads().length === 0) this.placeholder = this.addLocal("", "").id;
    this.emit();
  }

  /**
   * Remove the records of other windows whose text is safe: this window carries the very same text in its own
   * records. Anything else is kept where it is.
   */
  private prune() {
    if (!this.storage || this.dead) return;
    for (const [key, cached] of [...this.foreign]) {
      // the record may have grown since it was last seen: judge (and remove) what is stored now
      let r = cached;
      try {
        const raw = this.storage.getItem(key);
        if (raw === null) {
          this.foreign.delete(key);
          continue;
        }
        const now = parsePad(raw);
        if (!now) continue;
        r = now;
        this.foreign.set(key, now);
      } catch {
        continue;
      }
      let covered = isBlank(r) && !unsentText(r);
      for (const q of this.pads.values()) {
        if (covered) break;
        covered = sameText(q, r) && this.stored.has(q.id) && !isBlank(q);
      }
      if (!covered) continue;
      this.foreign.delete(key);
      try {
        this.storage.removeItem(key);
      } catch {
        /* nothing to do */
      }
    }
  }

  private addLocal(body: string, title: string): LocalPad {
    const max = Math.max(0, ...[...this.pads.values()].map((p) => p.position));
    const p: LocalPad = { id: this.newId(), title, body, position: max + 1, rev: 0, baseBody: "", baseTitle: "", baseStamp: "", epoch: this.epoch, chg: 0, serverPosition: null, state: "open", syncedState: "deleted", dirtyAt: null };
    this.pads.set(p.id, p);
    if (!isBlank(p)) p.dirtyAt = this.now();
    this.persist(p);
    return p;
  }

  // ------------------------------------------------------------------ what the person does
  select(id: string) {
    this.placeholder = null;
    if (!this.pads.has(id) || this.active === id) return;
    this.active = id;
    this.persistActive();
    this.emit();
  }

  setBody(id: string, body: string, caret?: number) {
    const p = this.pads.get(id);
    if (!p || p.body === body) return;
    if (this.placeholder === id) this.placeholder = null;
    const old = p.body;
    p.body = body;
    this.textChanged(p, old, caret);
    this.touch(p);
  }

  setTitle(id: string, title: string) {
    const p = this.pads.get(id);
    const t = title.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!p || p.title === t) return;
    if (this.placeholder === id) this.placeholder = null;
    p.title = t;
    this.touch(p);
  }

  private touch(p: LocalPad) {
    p.edited = true;
    p.error = undefined;
    p.retryAt = undefined; // new text: try at once
    if (p.dirtyAt === null && (textDirty(p) || p.rev === 0)) p.dirtyAt = this.now();
    if (!textDirty(p) && p.rev > 0) p.dirtyAt = null;
    if (p.body.length > BIG_BODY) this.persistLater(p);
    else this.persist(p); // before anything else: the text is on this computer now
    this.emit();
    clearTimeout(this.debounce);
    this.saveSince ??= this.now();
    this.debounce = setTimeout(() => {
      this.saveSince = null;
      void this.pump();
    }, this.pause(this.debounceMs, this.saveSince, SERVER_MAX_WAIT_MS));
  }

  newPad(body = "", title = ""): string {
    this.placeholder = null;
    const p = this.addLocal(body, title);
    this.active = p.id;
    this.persistActive();
    this.emit();
    if (!isBlank(p)) this.kick();
    return p.id;
  }

  /**
   * Close a tab: the pad is archived (Undo reopens it); a pad that never held a character just goes. "refused" =
   * the pad cannot be saved (too large ...), so it stays open rather than vanish into an archive that has not got it.
   */
  close(id: string): "archived" | "dropped" | "none" | "refused" {
    const p = this.pads.get(id);
    if (!p || p.state !== "open") return "none";
    if (p.error && unsentText(p)) return "refused";
    this.placeholder = null;
    const dropped = isBlank(p) && p.rev === 0; // nothing was ever in it and the server has never seen it
    p.state = dropped ? "deleted" : "archived";
    if (dropped) {
      this.forget(id);
      this.unpersist(id);
    } else {
      this.persist(p);
    }
    if (this.active === id) {
      const open = this.openPads();
      this.active = (open.find((x) => x.position > p.position) ?? open[open.length - 1])?.id ?? "";
    }
    if (this.openPads().length === 0) {
      const fresh = this.addLocal("", "");
      this.active = fresh.id;
    }
    this.persistActive();
    this.emit();
    this.kick();
    return dropped ? "dropped" : "archived";
  }

  /** Undo of a close (or opening a pad from the Archive). */
  async reopen(id: string): Promise<boolean> {
    this.placeholder = null;
    const p = this.pads.get(id);
    if (p) {
      p.state = "open";
      this.persist(p);
      this.active = id;
      this.persistActive();
      this.emit();
      this.kick();
      return true;
    }
    try {
      this.addFromServer(await this.api.unarchive(id), true);
      return true;
    } catch {
      return false;
    }
  }

  /** A pad the Archive list brought back (the server has already reopened it). */
  adopt(s: ServerPad) {
    this.addFromServer(s, true);
  }

  private addFromServer(s: ServerPad, activate: boolean) {
    this.placeholder = activate ? null : this.placeholder;
    const l = this.pads.get(s.id);
    if (l && unsentText(l)) {
      // this window holds text the server has not got: both are kept
      l.state = "open";
      this.conflict(l, s);
      if (activate) this.active = l.id;
      this.persistActive();
      this.persist(l);
      this.emit();
      return;
    }
    const p: LocalPad = {
      id: s.id, title: s.title, body: s.body, position: s.position, rev: s.rev, baseBody: s.body, baseTitle: s.title, baseStamp: s.updated_at, epoch: this.epoch, chg: 0,
      serverPosition: s.position, state: "open", syncedState: s.archived_at ? "archived" : "open", dirtyAt: null,
    };
    this.pads.set(p.id, p);
    this.persist(p);
    if (activate) {
      this.active = p.id;
      this.persistActive();
    }
    this.emit();
  }

  /** Move a tab to a place in the row (0 = first). */
  move(id: string, index: number) {
    this.placeholder = null;
    const open = this.openPads();
    const at = open.findIndex((p) => p.id === id);
    if (at < 0) return;
    const to = Math.max(0, Math.min(index, open.length - 1));
    if (to === at) return;
    const others = open.filter((p) => p.id !== id);
    const before = others[to - 1]?.position;
    const after = others[to]?.position;
    const p = this.pads.get(id)!;
    p.position = before === undefined ? (after ?? 1) - 1 : after === undefined ? before + 1 : (before + after) / 2;
    this.persist(p);
    this.emit();
    this.kick();
  }

  // ------------------------------------------------------------------ clean-up undo
  /** Remember a clean-up that replaced `before` with `after` at `start`. */
  recordEdit(padId: string, start: number, before: string, after: string): EditRecord {
    const p = this.pads.get(padId);
    if (p && this.popped?.padId === padId) {
      // this clean-up happens to give back the text of before the last one: it is an edit of its own
      this.edits.set(this.popped.id, this.popped);
      p.prevVer = this.popped.ver;
      p.ver = ++this.verClock;
    }
    this.popped = null;
    const rec: EditRecord = { id: ++this.editSeq, padId, start, origStart: start, before, after, ver: p?.ver ?? 0, prevVer: p?.prevVer ?? 0, broken: false };
    this.edits.set(rec.id, rec);
    for (const k of [...this.edits.keys()].slice(0, Math.max(0, this.edits.size - EDIT_MEMORY))) this.edits.delete(k);
    this.emit(); // the menu offers it
    return rec;
  }

  /** The newest clean-up of a pad; `untouched` = the pad's text is exactly as that clean-up left it. */
  lastEdit(padId: string): { rec: EditRecord; untouched: boolean } | null {
    const p = this.pads.get(padId);
    const rec = this.topEdit(padId);
    return p && rec ? { rec, untouched: (p.ver ?? 0) === rec.ver } : null;
  }

  private topEdit(padId: string): EditRecord | null {
    let top: EditRecord | null = null;
    for (const e of this.edits.values()) if (e.padId === padId) top = e;
    return top;
  }

  /**
   * Put `before` back where the clean-up wrote. Only when that is certain: nothing has changed inside what it wrote,
   * and its place is followed through every change before it. The text is never searched for elsewhere.
   */
  undoEdit(rec: EditRecord): boolean {
    const p = this.pads.get(rec.padId);
    if (!p || !this.edits.has(rec.id)) return false;
    const exact = (p.ver ?? 0) === rec.ver;
    const start = exact ? rec.origStart : rec.start;
    if ((!exact && rec.broken) || !p.body.startsWith(rec.after, start)) {
      this.edits.delete(rec.id); // it cannot be taken back any more; the one before it is offered next
      this.emit();
      return false;
    }
    const next = p.body.slice(0, start) + rec.before + p.body.slice(start + rec.after.length);
    if (!exact) this.edits.delete(rec.id);
    this.setBody(rec.padId, next);
    this.popped = null;
    this.edits.delete(rec.id);
    this.emit();
    return true;
  }

  /** The text of a pad went from `old` to `next` (typing, undo, another window): follow the clean-up records. */
  private textChanged(p: LocalPad, old: string, caret?: number) {
    const next = p.body;
    this.popped = null;
    if (old === next) return;
    const top = this.topEdit(p.id);
    if (top && (p.ver ?? 0) === top.ver && next.length === old.length - top.after.length + top.before.length && next === old.slice(0, top.origStart) + top.before + old.slice(top.origStart + top.after.length)) {
      // taken back (by the browser's own undo, or from here): the pad is as before it
      this.edits.delete(top.id);
      this.popped = top;
      p.ver = top.prevVer;
      for (const r of this.edits.values()) if (r.padId === p.id && r.ver === p.ver) Object.assign(r, { start: r.origStart, broken: false });
      return;
    }
    p.prevVer = p.ver ?? 0;
    p.ver = ++this.verClock;
    let mine: ReturnType<typeof changedRange> | undefined;
    for (const r of this.edits.values()) {
      if (r.padId !== p.id || r.broken) continue;
      mine ??= changedRange(old, next, caret);
      const end = r.start + r.after.length;
      const empty = r.after === ""; // text put exactly where something was removed: before or after cannot be told
      if (mine.to < r.start || (!empty && mine.to === r.start)) r.start += next.length - old.length;
      else if (!(mine.from > end || (!empty && mine.from === end))) r.broken = true;
    }
  }

  // ------------------------------------------------------------------ talking to the server
  private needsWork(p: LocalPad): boolean {
    if (p.error) return false;
    if (p.rev === 0) return p.state === "deleted" ? true : !isBlank(p) || p.state !== "open";
    return textDirty(p) || positionDirty(p) || p.state !== p.syncedState;
  }

  private kick() {
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.pump(), 0);
  }

  /** Save everything now; resolves when nothing is waiting (or the server cannot be reached). */
  async flush(): Promise<void> {
    clearTimeout(this.debounce);
    clearTimeout(this.retry);
    for (const p of this.pads.values()) p.retryAt = undefined;
    await this.pump();
  }

  /**
   * The page is going away. The normal save is not cancelled: it starts at once. Besides, every pad that waits is
   * sent in a request that outlives the page (new pads too), as far as the browser's 64 KB budget goes.
   */
  flushOnHide() {
    if (this.dead) return;
    this.flushLocal();
    clearTimeout(this.debounce);
    let budget = KEEPALIVE_MAX;
    const waiting = [...this.pads.values()].filter((p) => !p.error && unsentText(p)).sort((a, b) => (a.dirtyAt ?? 0) - (b.dirtyAt ?? 0));
    for (const p of waiting) {
      const sent = { body: p.body, title: p.title };
      const send =
        p.rev === 0
          ? { size: utf8(JSON.stringify({ id: p.id, ...sent, position: p.position })), run: () => this.api.create({ id: p.id, ...sent, position: p.position }, true) }
          : (() => {
              const changes: { title?: string; body?: string; expected_rev: number; expected_stamp?: string } = { expected_rev: p.rev };
              if (p.baseStamp) changes.expected_stamp = p.baseStamp;
              if (p.body !== p.baseBody) changes.body = p.body;
              if (p.title !== p.baseTitle) changes.title = p.title;
              return { size: utf8(JSON.stringify(changes)), run: () => this.api.patch(p.id, changes, true) };
            })();
      if (send.size + 300 > budget) continue; // too large for this: the normal save below still sends it
      budget -= send.size + 300;
      this.maybeSent(p, sent); // if the answer is lost, the next save knows the server may already hold this
      void send.run().catch(() => undefined);
    }
    void this.pump();
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.dead) return;
    this.pumping = true;
    try {
      for (;;) {
        const p = this.nextWork();
        if (!p) break;
        this.inflight = p.id;
        this.emit();
        const outcome = await this.syncOne(p);
        this.inflight = null;
        if (outcome === "offline") {
          this.offline = true;
          this.failures++;
          this.emit();
          clearTimeout(this.retry);
          this.retry = setTimeout(() => void this.pump(), this.backoff[Math.min(this.failures - 1, this.backoff.length - 1)]);
          return;
        }
        this.offline = false;
        this.failures = 0;
        this.emit();
      }
      // pads the server refused with an error of its own wait their turn; the others have been saved above
      const due = [...this.pads.values()].filter((p) => p.retryAt !== undefined && this.needsWork(p)).map((p) => p.retryAt!);
      if (due.length) {
        clearTimeout(this.retry);
        this.retry = setTimeout(() => void this.pump(), Math.max(0, Math.min(...due) - this.now()));
      }
    } finally {
      this.pumping = false;
      this.inflight = null;
    }
    this.emit();
  }

  private nextWork(): LocalPad | undefined {
    let best: LocalPad | undefined;
    const t = this.now();
    for (const p of this.pads.values()) {
      if (!this.needsWork(p)) continue;
      if (p.rev === 0 && isBlank(p) && p.state === "open") continue;
      if (p.retryAt !== undefined && p.retryAt > t) continue;
      if (!best || (p.dirtyAt ?? 0) < (best.dirtyAt ?? 0)) best = p;
    }
    return best;
  }

  private async syncOne(p: LocalPad): Promise<"ok" | "offline"> {
    p.chg = ++this.tick; // a list asked for before this save finished must not judge the pad
    const sentBody = p.body;
    const sentTitle = p.title;
    try {
      if (p.rev === 0) {
        if (p.state !== "open" && isBlank(p)) {
          this.forget(p.id);
          this.unpersist(p.id);
          return "ok";
        }
        p.attempt = { body: sentBody, title: sentTitle };
        const r = await this.api.create({ id: p.id, title: sentTitle, body: sentBody, position: p.position });
        if (r.body !== sentBody || r.title !== sentTitle) this.conflict(p, r);
        else this.adoptReply(p, r, sentBody, sentTitle);
      } else if (textDirty(p)) {
        const changes: { title?: string; body?: string; position?: number; expected_rev: number; expected_stamp?: string } = { expected_rev: p.rev };
        if (p.baseStamp) changes.expected_stamp = p.baseStamp;
        if (p.body !== p.baseBody) changes.body = sentBody;
        if (p.title !== p.baseTitle) changes.title = sentTitle;
        if (positionDirty(p)) Object.assign(changes, { position: p.position });
        p.attempt = { body: sentBody, title: sentTitle };
        this.adoptReply(p, await this.api.patch(p.id, changes), sentBody, sentTitle);
      } else if (positionDirty(p)) {
        const r = await this.api.patch(p.id, { position: p.position });
        this.reconcile(p, r);
        p.serverPosition = r.position;
      } else {
        await this.syncState(p);
      }
      this.finish(p);
      return "ok";
    } catch (e) {
      return await this.failed(p, e);
    }
  }

  private async syncState(p: LocalPad) {
    const expect = { expected_rev: p.rev, ...(p.baseStamp ? { expected_stamp: p.baseStamp } : {}) };
    if (p.state === "deleted") {
      await this.api.remove(p.id);
      p.syncedState = "deleted";
    } else if (p.state === "archived") {
      if (p.syncedState === "deleted") {
        this.reconcile(p, await this.api.restore(p.id));
        p.syncedState = "open";
      } else {
        this.reconcile(p, await this.api.archive(p.id, expect));
        p.syncedState = "archived";
      }
    } else if (p.syncedState === "deleted") {
      this.reconcile(p, await this.api.restore(p.id));
      p.syncedState = "open";
    } else {
      this.reconcile(p, await this.api.unarchive(p.id, expect));
      p.syncedState = "open";
    }
  }

  /** The server took this save: remember its revision; what was typed since stays unsaved. */
  private adoptReply(p: LocalPad, r: ServerPad, sentBody: string, sentTitle: string) {
    this.rebase(p, r, { body: sentBody, title: sentTitle }); // the server stores text exactly
  }

  private maybeSent(p: LocalPad, t: { body: string; title: string }) {
    p.sent = withSent(p.sent, t);
  }

  private sentMatch(p: LocalPad, s: ServerPad): { body: string; title: string } | undefined {
    return p.sent?.find((x) => x.body === s.body && x.title === s.title);
  }

  /** The server's copy `s` is now the version this window's text is based on. `base` = the text that version holds. */
  private rebase(p: LocalPad, s: ServerPad, base: { body: string; title: string } = { body: s.body, title: s.title }) {
    p.chg = ++this.tick;
    if (this.epoch >= 0) p.epoch = this.epoch; // in step with the server as of the last restore count seen
    p.rev = s.rev;
    p.baseStamp = s.updated_at;
    p.baseBody = base.body;
    p.baseTitle = base.title;
    p.serverPosition = s.position;
    p.syncedState = s.archived_at ? "archived" : "open";
    p.sent = undefined;
    p.attempt = undefined;
    p.error = undefined;
    p.fails = undefined;
    p.retryAt = undefined;
    if (!textDirty(p)) p.dirtyAt = null;
  }

  /**
   * A reply that carries the pad (to a move, archive, unarchive or restore). Its revision is only taken over when
   * its text is what this window already knows; otherwise someone changed the pad and it is handled like a refusal.
   */
  private reconcile(p: LocalPad, r: ServerPad) {
    if (r.body === p.baseBody && r.title === p.baseTitle) {
      const state = p.syncedState;
      this.rebase(p, r, { body: p.baseBody, title: p.baseTitle });
      p.syncedState = state; // the caller says which state it asked for
      return;
    }
    this.conflict(p, r);
  }

  private finish(p: LocalPad) {
    p.chg = ++this.tick;
    p.dirtyAt = textDirty(p) ? (p.dirtyAt ?? this.now()) : null;
    p.fails = undefined;
    p.retryAt = undefined;
    if (this.foreign.size) this.prune();
    if (p.state !== "open" && p.syncedState === p.state && !textDirty(p)) {
      this.unpersist(p.id); // the server has it: kept in memory only, for Undo
      if (p.state === "deleted") this.forget(p.id);
      this.trimClosed();
    } else {
      this.persist(p);
    }
  }

  private trimClosed() {
    const closed = [...this.pads.values()].filter((p) => p.state !== "open");
    for (const p of closed.slice(0, Math.max(0, closed.length - 20))) this.forget(p.id);
  }

  private async failed(p: LocalPad, e: unknown): Promise<"ok" | "offline"> {
    const status = e instanceof ScratchHttpError ? e.status : undefined;
    if (p.attempt && !isRestoredError(e) && (status === undefined || status >= 500)) this.maybeSent(p, p.attempt); // the server may have taken it
    p.attempt = undefined;
    if (status === undefined) {
      this.persist(p);
      return "offline"; // the server cannot be reached: nothing can be saved now
    }
    if (status >= 500 || status === 401 || status === 403 || status === 408 || status === 429) {
      // this pad meets trouble; the others are still tried
      p.fails = (p.fails ?? 0) + 1;
      p.retryAt = this.now() + (this.backoff[Math.min(p.fails - 1, this.backoff.length - 1)] ?? 1000);
      this.persist(p);
      return "ok";
    }
    if (status === 409 && e instanceof ScratchHttpError) {
      if (e.current) {
        this.conflict(p, e.current);
        this.finish(p);
      } else this.reId(p); // deleted in the meantime: this text starts a new pad. The old record stays gone (no finish)
      return "ok";
    }
    if (status === 404) {
      let epoch = -1;
      if (!unsentText(p) || isBlank(p)) {
        try {
          epoch = await this.api.epoch();
        } catch {
          return "offline"; // cannot tell a restore from a deletion now
        }
      }
      // gone on the server. Saved text of a pad deleted for good is let go; after a restore (the server went back
      // to a backup) or when this window cannot tell, the text is put back from what is kept here
      const restored = p.epoch < 0 || p.epoch !== epoch;
      if (!unsentText(p) && (!restored || isBlank(p))) {
        this.dropEverywhere(p.id);
      } else {
        p.rev = 0;
        p.baseBody = "";
        p.baseTitle = "";
        p.baseStamp = "";
        p.syncedState = "deleted";
        p.dirtyAt = p.dirtyAt ?? this.now();
        this.persist(p);
      }
      return "ok";
    }
    p.error = e instanceof Error ? e.message : "This pad could not be saved.";
    this.persist(p);
    return "ok";
  }

  /** A pad that is gone for good: its saved copy here and every saved record of it in other windows go too. */
  private dropEverywhere(id: string) {
    this.forget(id);
    this.unpersist(id);
    for (const [key, cached] of [...this.foreign]) {
      const r = this.readForeign(key) ?? cached;
      if (r.id !== id || unsentText(r)) continue; // unsaved text of another window stays
      this.foreign.delete(key);
      try {
        this.storage?.removeItem(key);
      } catch {
        /* nothing to do */
      }
    }
  }

  /** The server holds another version of this pad than the one this window's text was based on. */
  private conflict(p: LocalPad, s: ServerPad) {
    if (s.body === p.body && s.title === p.title) return this.rebase(p, s); // nothing to choose between
    const mine = this.sentMatch(p, s);
    if (mine) return this.rebase(p, s, mine); // our own save arrived, only its answer did not
    if (s.body === p.baseBody && s.title === p.baseTitle) return this.rebase(p, s, { body: p.baseBody, title: p.baseTitle }); // only the revision moved
    const wentBack = s.rev < p.rev || (s.rev === p.rev && p.baseStamp !== "" && !sameStamp(s.updated_at, p.baseStamp)); // an older backup was restored
    if ((!unsentText(p) && !wentBack) || (p.rev > 0 && isBlank(p)) || (p.rev === 0 && isBlank(p))) return this.takeServerCopy(p, s);
    this.keepBoth(p, s);
  }

  /** Keep both: this window's text goes to a new pad, the pad shows what the server holds. */
  private keepBoth(p: LocalPad, s: ServerPad) {
    const from = padLabel(p.title, p.body, 24);
    const copy = this.addLocal(p.body, `${from} (other window)`);
    copy.position = p.position + 0.5 * ((this.openPads().find((x) => x.position > p.position && x.id !== copy.id)?.position ?? p.position + 1) - p.position);
    copy.dirtyAt = this.now();
    if (p.state !== "open") copy.state = "archived"; // it was closed here: its text rests in the archive too
    this.persist(copy);
    this.handOver(p, copy);
    this.takeServerCopy(p, s);
    p.position = s.position;
    if (this.active === p.id) {
      this.active = copy.id;
      this.persistActive();
    }
    this.noticeListeners.forEach((f) => f({ kind: "conflict", from, copyId: copy.id }));
  }

  /** The person's text now lives in `copy`: the text box, and what can be undone in it, go with it. */
  private handOver(from: LocalPad, copy: LocalPad) {
    copy.key = from.key ?? from.id;
    from.key = `${from.id}:${++this.keySeq}`;
    copy.ver = from.ver;
    copy.prevVer = from.prevVer;
    for (const r of this.edits.values()) if (r.padId === from.id) r.padId = copy.id;
  }

  /** This pad's id is taken by a deleted pad: the text carries on under a new id. */
  private reId(p: LocalPad) {
    const copy = this.addLocal(p.body, p.title);
    copy.position = p.position;
    copy.state = p.state === "open" ? "open" : "archived";
    this.persist(copy);
    this.handOver(p, copy);
    if (this.active === p.id) this.active = copy.id;
    this.forget(p.id);
    this.unpersist(p.id);
  }

  // ------------------------------------------------------------------ the other windows
  /** Read the server's pads: new ones appear, pads nobody here touched are brought up to date. */
  async refresh(): Promise<void> {
    if (this.dead) return;
    const mark = this.tick; // what this window changes after this moment is newer than any answer asked for now
    let list: ServerPad[];
    try {
      list = await this.api.list();
    } catch {
      this.loaded = true;
      this.emit();
      return;
    }
    let epoch = this.epoch;
    try {
      epoch = await this.api.epoch();
    } catch {
      /* unknown now: the version checks below still work */
    }
    // The answers can be older than a save that finished meanwhile: a pad touched since, or being sent, is not judged.
    const fresh = (l: LocalPad) => l.chg <= mark && this.inflight !== l.id;
    // and before an answer is read as "the server went back", the pad is asked for again
    const confirmed = async (s: ServerPad) => {
      try {
        const w = await this.api.state(s.id);
        return w.state === "open" && w.rev === s.rev && w.updated_at !== null && sameStamp(w.updated_at, s.updated_at);
      } catch {
        return false;
      }
    };
    const restored = (c: { epoch: number }) => c.epoch >= 0 && c.epoch !== epoch; // written before the server went back to a backup
    const ids = new Set(list.map((s) => s.id));
    for (const l of this.pads.values()) {
      const sv = list.find((x) => x.id === l.id);
      if (!restored(l) || l.rev === 0 || !fresh(l) || isBlank(l)) continue;
      if (sv && sameText(sv, l)) {
        if (l.state === "open") this.rebase(l, sv, { body: sv.body, title: sv.title });
        l.epoch = epoch;
        continue;
      }
      // what this window knows may no longer be on the server: it is a draft again, and the save keeps both
      this.draftAgain(l);
      l.epoch = epoch;
    }
    for (const r of [...this.foreign.values()]) {
      if (!restored(r) || isBlank(r) || list.some((x) => sameText(x, r))) continue;
      if ([...this.pads.values()].some((q) => sameText(q, r) && !isBlank(q))) continue;
      this.absorb(r);
    }
    this.epoch = epoch;
    for (const s of list) {
      const l = this.pads.get(s.id);
      if (!l) {
        if ((this.gone.get(s.id) ?? 0) > mark) continue; // let go of while this list was on its way
        this.addFromServer(s, false);
        continue;
      }
      if (!fresh(l)) continue;
      if (l.state === "archived" && l.syncedState === "archived" && !unsentText(l) && s.rev > l.rev) {
        l.state = "open"; // before the copy is stored: the record must say it is open
        l.syncedState = "open";
        this.takeServerCopy(l, s); // closed here, opened again in another window: a tab again
        continue;
      }
      if (l.state !== "open" || l.rev === 0) continue;
      const same = l.rev === s.rev && (l.baseStamp === "" || sameStamp(l.baseStamp, s.updated_at));
      if (same) {
        if (l.epoch !== epoch && !unsentText(l)) {
          l.epoch = epoch; // the server agrees with this copy: it is in step with this epoch now
          this.persist(l);
        }
        continue;
      }
      const wentBack = s.rev < l.rev || (s.rev === l.rev && l.baseStamp !== "" && !sameStamp(s.updated_at, l.baseStamp));
      if (wentBack) {
        if (!(await confirmed(s)) || !fresh(l) || this.pads.get(l.id) !== l) continue; // the list was only old
        this.conflict(l, s);
      } else if (!textDirty(l)) this.conflict(l, s); // (a pad with unsaved text meets a newer server copy when it is saved)
      else if (this.sentMatch(l, s)) this.conflict(l, s);
    }
    // pads this window shows that the server's open list does not: closed or deleted elsewhere, or gone with a restore
    for (const l of [...this.pads.values()]) {
      if (l.state !== "open" || l.rev === 0 || ids.has(l.id) || !fresh(l)) continue;
      let where: PadWhere;
      try {
        where = await this.api.state(l.id);
      } catch {
        continue; // cannot tell now: leave the pad alone
      }
      if (this.pads.get(l.id) !== l || l.state !== "open" || !fresh(l)) continue;
      if (where.state === "open") continue; // made after the list was drawn up
      const there = where.updated_at ?? "";
      // closed or deleted elsewhere is fine when that version came after ours (or is ours)
      const kept = where.state !== "missing" && (where.rev > l.rev || (where.rev === l.rev && (l.baseStamp === "" || sameStamp(there, l.baseStamp))));
      if (where.state === "missing") {
        // not on the server at all: after a restore (or when this window cannot tell) its text is a draft again;
        // otherwise it was deleted for good, and its saved copies go with it. Text typed since is always kept.
        if (unsentText(l) || l.epoch < 0 || restored(l)) this.draftAgain(l);
        else this.dropEverywhere(l.id);
      } else if (!kept && !unsentText(l)) {
        this.draftAgain(l); // an older or other version than ours is there: a restored backup
      } else if (kept && !unsentText(l)) {
        this.forget(l.id); // archived or deleted in another window, and the server has it
        this.unpersist(l.id);
      }
    }
    // another window's saved copy that the server has gone back on (an older backup came back) is a draft again
    const byId = new Map(list.map((x) => [x.id, x]));
    for (const r of [...this.foreign.values()]) {
      const sv = byId.get(r.id);
      if (!sv || unsentText(r) || sameText(r, sv)) continue;
      const back = sv.rev < r.rev || (sv.rev === r.rev && r.baseStamp !== "" && !sameStamp(sv.updated_at, r.baseStamp));
      if (!back || [...this.pads.values()].some((q) => sameText(q, r) && !isBlank(q))) continue;
      const mine = this.pads.get(r.id);
      if (mine && !fresh(mine)) continue;
      if (!(await confirmed(sv))) continue;
      this.absorb(r);
    }
    this.prune();
    if (!this.listed) {
      // once: the empty pad made while the server was not read yet, if nobody has used it
      this.listed = true;
      const ph = this.placeholder ? this.pads.get(this.placeholder) : undefined;
      if (ph && list.length > 0 && ph.rev === 0 && isBlank(ph) && ph.state === "open") {
        this.forget(ph.id);
        this.unpersist(ph.id);
      }
      this.placeholder = null;
    }
    if (this.openPads().length === 0) this.addLocal("", "");
    this.loaded = true;
    this.emit();
    void this.pump();
  }

  /** The server does not hold what this window knows: it is a draft again (the save keeps both versions). */
  private draftAgain(l: LocalPad) {
    l.rev = 0;
    l.baseBody = "";
    l.baseTitle = "";
    l.baseStamp = "";
    l.serverPosition = null;
    l.syncedState = "deleted";
    l.dirtyAt = l.dirtyAt ?? this.now();
    l.sent = undefined;
    this.persist(l);
  }

  /** Another window's record becomes a pad of this window. */
  private absorb(r: LocalPad) {
    const copy = this.addLocal(r.body, `${padLabel(r.title, r.body, 24)}${COPY_TAG}`);
    copy.position = r.position + 0.01;
    copy.dirtyAt = this.now();
    this.persist(copy);
  }

  private takeServerCopy(l: LocalPad, s: ServerPad) {
    l.chg = ++this.tick;
    if (this.epoch >= 0) l.epoch = this.epoch;
    l.edited = false;
    const old = l.body;
    l.body = l.baseBody = s.body;
    this.textChanged(l, old);
    l.title = l.baseTitle = s.title;
    l.baseStamp = s.updated_at;
    l.rev = s.rev;
    l.position = l.serverPosition = s.position;
    l.syncedState = s.archived_at ? "archived" : "open";
    l.dirtyAt = null;
    l.sent = undefined;
    l.error = undefined;
    l.retryAt = undefined;
    this.persist(l);
  }

  /** Another tab of this browser changed its local record of a pad. Only saved, settled copies are taken over. */
  onStorage(key: string | null, value: string | null) {
    const head = this.prefix + "pad.";
    if (!key?.startsWith(head)) {
      if (key === null) void this.refresh();
      return;
    }
    if (key.endsWith("." + this.win)) return; // our own
    if (value === null) this.foreign.delete(key);
    else {
      const rec = parsePad(value);
      if (rec) this.foreign.set(key, rec);
    }
    const rest = key.slice(head.length);
    const id = rest.includes(".") ? rest.slice(0, rest.lastIndexOf(".")) : rest;
    const l = this.pads.get(id);
    if (value === null) {
      // the other window closed it (or dropped it): the server tells where it went
      if (l && l.state === "open" && l.rev > 0 && !textDirty(l) && this.inflight !== id) void this.refresh();
      return;
    }
    const other = parsePad(value);
    if (!other || other.id !== id || other.state !== "open") return;
    if (!l) {
      if (other.rev === 0 || textDirty(other)) return; // another window's unsaved text is read when a window opens
      this.pads.set(id, other);
      this.persist(other);
      this.emit();
      return;
    }
    if (l.state !== "open" || this.inflight === id) return;
    if (other.rev > l.rev && !textDirty(other) && !textDirty(l)) {
      this.takeServerCopy(l, { id, title: other.title, body: other.body, position: other.position, rev: other.rev, archived_at: null, created_at: "", updated_at: other.baseStamp });
      this.emit();
    } else if (this.offline && !l.edited && other.rev === l.rev && !sameText(other, l) && (!unsentText(l) || (other.body.includes(l.body) && other.title === l.title)) && (other.rev === 0 || sameStamp(other.baseStamp, l.baseStamp))) {
      // the same pad, from the same saved version, typed on in another window while this one only looks: follow it
      const old = l.body;
      l.body = other.body;
      l.title = other.title;
      this.textChanged(l, old);
      if (unsentText(l)) l.dirtyAt = l.dirtyAt ?? other.dirtyAt ?? this.now();
      else l.dirtyAt = null;
      this.persist(l);
      this.emit();
      this.kick();
    }
  }

  /** Read the server, then save whatever was recovered from this computer. Call once when the app starts. */
  async start(): Promise<void> {
    void this.pump();
    await this.refresh();
  }

  /** Saved, nothing waiting: used by tests and by "leave this page?" checks. */
  get idle() {
    return ![...this.pads.values()].some((p) => this.needsWork(p)) && this.inflight === null;
  }
}

function parsePad(raw: string | null): LocalPad | null {
  if (!raw) return null;
  try {
    const p = JSON.parse(raw) as Partial<Omit<LocalPad, "baseBody">> & { baseBody?: string | null };
    if (typeof p.id !== "string" || typeof p.body !== "string") return null;
    const sent = Array.isArray(p.sent) ? p.sent.filter((x) => typeof x?.body === "string" && typeof x?.title === "string").map((x) => ({ body: x.body, title: x.title })) : undefined;
    return {
      id: p.id,
      title: typeof p.title === "string" ? p.title : "",
      body: p.body,
      position: typeof p.position === "number" ? p.position : 0,
      rev: typeof p.rev === "number" ? p.rev : 0,
      baseBody: p.baseBody === null ? p.body : typeof p.baseBody === "string" ? p.baseBody : "",
      baseTitle: typeof p.baseTitle === "string" ? p.baseTitle : "",
      baseStamp: typeof p.baseStamp === "string" ? p.baseStamp : "",
      chg: 0,
      epoch: typeof p.epoch === "number" ? p.epoch : -1,
      serverPosition: typeof p.serverPosition === "number" ? p.serverPosition : null,
      state: p.state === "archived" || p.state === "deleted" ? p.state : "open",
      syncedState: p.syncedState === "archived" || p.syncedState === "open" ? p.syncedState : "deleted",
      dirtyAt: typeof p.dirtyAt === "number" ? p.dirtyAt : null,
      sent: sent?.length ? sent : undefined,
    };
  } catch {
    return null;
  }
}

function safeLocalStorage(): StorageLike | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}
