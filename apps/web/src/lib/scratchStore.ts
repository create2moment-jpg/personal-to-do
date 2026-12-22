/**
 * The Scratchpad's memory: what is typed is never lost.
 *
 * - Every change goes to localStorage at once (one record per pad), and to the server a moment later.
 * - One request at a time, in the order the pads were changed. A failed request keeps the text, says "Offline" and
 *   retries with a growing delay (and at once when the browser says it is back online or the page is shown again).
 * - A save names the revision it is based on. If another window saved first, the server refuses it and sends its
 *   copy: the text of THIS window is kept in a new pad "… (other window)" and the pad shows what the server holds,
 *   so nothing is ever overwritten. A pad nobody here touched is simply refreshed from the server.
 * - Closing a tab archives the pad (Undo reopens it). Empty pads are dropped without a trace.
 * - If localStorage is full or blocked the server still gets every change; the status says the text is not kept
 *   on this computer.
 */

import { type ScratchApi, ScratchHttpError, type ServerPad } from "./scratchApi";
import { padLabel } from "./scratchClean";

export type PadState = "open" | "archived" | "deleted";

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
  serverPosition: number | null;
  /** Where the person wants it, and what the server has. */
  state: PadState;
  syncedState: PadState;
  /** When the first unsaved change was made (orders the saves). */
  dirtyAt: number | null;
  /** A refusal that retrying cannot fix (too large ...), shown until the next edit. */
  error?: string;
}

export interface PadView {
  id: string;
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
  /** False when this browser would not keep the text (storage full or blocked). */
  localOk: boolean;
  loaded: boolean;
}

export type Notice = { kind: "conflict"; from: string; copyId: string };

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
  debounceMs?: number;
  backoffMs?: number[];
}

const KEEPALIVE_MAX = 60_000; // a request that outlives the page is limited to 64 KB

export function makeId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (c?.randomUUID) return c.randomUUID();
  return "p" + Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

const isBlank = (p: LocalPad) => p.body === "" && p.title === "";
const textDirty = (p: LocalPad) => p.body !== p.baseBody || p.title !== p.baseTitle;
const positionDirty = (p: LocalPad) => p.serverPosition !== null && p.position !== p.serverPosition;

export class ScratchStore {
  private pads = new Map<string, LocalPad>();
  private active = "";
  private offline = false;
  private localOk = true;
  private loaded = false;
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
  private readonly debounceMs: number;
  private readonly backoff: number[];

  constructor(deps: StoreDeps) {
    this.api = deps.api;
    this.storage = deps.storage === undefined ? safeLocalStorage() : deps.storage;
    this.now = deps.now ?? Date.now;
    this.newId = deps.newId ?? makeId;
    this.prefix = deps.prefix ?? "ppos.scratch.";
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

  private status(): { status: SaveStatus; message: string } {
    const all = [...this.pads.values()];
    const err = all.find((p) => p.error);
    if (err) return { status: "error", message: err.error! };
    const pending = all.some((p) => this.needsWork(p) || p.id === this.inflight);
    if (!pending) return { status: "saved", message: "" };
    if (this.offline) return { status: "offline", message: "Offline: your text is kept and will be saved when Personal OS is back." };
    return { status: "saving", message: "" };
  }

  private build(): Snapshot {
    const open = this.openPads();
    const { status, message } = this.status();
    const active = open.find((p) => p.id === this.active)?.id ?? open[0]?.id ?? "";
    return {
      pads: open.map((p) => ({ id: p.id, title: p.title, body: p.body, label: padLabel(p.title, p.body, 60), rev: p.rev })),
      activeId: active,
      status,
      message,
      localOk: this.localOk,
      loaded: this.loaded,
    };
  }

  // ------------------------------------------------------------------ local copy
  private key(id: string) {
    return `${this.prefix}pad.${id}`;
  }

  private write(key: string, value: string) {
    if (!this.storage) {
      this.localOk = false;
      return;
    }
    try {
      this.storage.setItem(key, value);
      this.localOk = true;
    } catch {
      this.localOk = false; // full or blocked: the server still gets everything
    }
  }

  private persist(p: LocalPad) {
    // the saved copy is only stored a second time while there are unsaved changes (it can be 1 MB)
    this.write(this.key(p.id), JSON.stringify({ ...p, baseBody: p.baseBody === p.body ? null : p.baseBody }));
  }

  private unpersist(id: string) {
    try {
      this.storage?.removeItem(this.key(id));
    } catch {
      /* nothing to do */
    }
  }

  private persistActive() {
    this.write(`${this.prefix}active`, this.active);
  }

  private loadLocal() {
    const s = this.storage;
    try {
      if (s) {
        for (let i = 0; i < s.length; i++) {
          const k = s.key(i);
          if (!k?.startsWith(this.prefix + "pad.")) continue;
          const p = parsePad(s.getItem(k));
          if (p) this.pads.set(p.id, p);
        }
        this.active = s.getItem(`${this.prefix}active`) ?? "";
      }
    } catch {
      /* unreadable: start from the server */
    }
    if (this.openPads().length === 0) this.addLocal("", "");
    this.emit();
  }

  private addLocal(body: string, title: string): LocalPad {
    const max = Math.max(0, ...[...this.pads.values()].map((p) => p.position));
    const p: LocalPad = { id: this.newId(), title, body, position: max + 1, rev: 0, baseBody: "", baseTitle: "", serverPosition: null, state: "open", syncedState: "deleted", dirtyAt: null };
    this.pads.set(p.id, p);
    if (!isBlank(p)) p.dirtyAt = this.now();
    this.persist(p);
    return p;
  }

  // ------------------------------------------------------------------ what the person does
  select(id: string) {
    if (!this.pads.has(id) || this.active === id) return;
    this.active = id;
    this.persistActive();
    this.emit();
  }

  setBody(id: string, body: string) {
    const p = this.pads.get(id);
    if (!p || p.body === body) return;
    p.body = body;
    this.touch(p);
  }

  setTitle(id: string, title: string) {
    const p = this.pads.get(id);
    const t = title.replace(/\s+/g, " ").trim().slice(0, 200);
    if (!p || p.title === t) return;
    p.title = t;
    this.touch(p);
  }

  private touch(p: LocalPad) {
    p.error = undefined;
    if (p.dirtyAt === null && (textDirty(p) || p.rev === 0)) p.dirtyAt = this.now();
    if (!textDirty(p) && p.rev > 0) p.dirtyAt = null;
    this.persist(p); // before anything else: the text is on this computer now
    this.emit();
    clearTimeout(this.debounce);
    this.debounce = setTimeout(() => void this.pump(), this.debounceMs);
  }

  newPad(body = "", title = ""): string {
    const p = this.addLocal(body, title);
    this.active = p.id;
    this.persistActive();
    this.emit();
    if (!isBlank(p)) this.kick();
    return p.id;
  }

  /** Close a tab: the pad is archived (Undo reopens it); an empty one just goes. Returns what happened. */
  close(id: string): "archived" | "dropped" | "none" {
    const p = this.pads.get(id);
    if (!p || p.state !== "open") return "none";
    const dropped = isBlank(p); // only a pad with nothing in it just goes
    p.state = dropped ? "deleted" : "archived";
    if (dropped && p.rev === 0) {
      this.pads.delete(id);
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
    const p: LocalPad = {
      id: s.id, title: s.title, body: s.body, position: s.position, rev: s.rev, baseBody: s.body, baseTitle: s.title,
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
    await this.pump();
  }

  /** The page is going away: send what waits in a request that outlives it. The local copy is already safe. */
  flushOnHide() {
    clearTimeout(this.debounce);
    if (this.pumping) return;
    for (const p of this.pads.values()) {
      if (p.rev === 0 || !textDirty(p) || p.error || p.body.length > KEEPALIVE_MAX / 4) continue;
      void this.api.patch(p.id, { title: p.title, body: p.body, expected_rev: p.rev }, true).catch(() => undefined);
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping) return;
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
    } finally {
      this.pumping = false;
      this.inflight = null;
    }
    this.emit();
  }

  private nextWork(): LocalPad | undefined {
    let best: LocalPad | undefined;
    for (const p of this.pads.values()) {
      if (!this.needsWork(p)) continue;
      if (p.rev === 0 && isBlank(p) && p.state === "open") continue;
      if (!best || (p.dirtyAt ?? 0) < (best.dirtyAt ?? 0)) best = p;
    }
    return best;
  }

  private async syncOne(p: LocalPad): Promise<"ok" | "offline"> {
    const sentBody = p.body;
    const sentTitle = p.title;
    try {
      if (p.rev === 0) {
        if (p.state !== "open" && isBlank(p)) {
          this.pads.delete(p.id);
          this.unpersist(p.id);
          return "ok";
        }
        const r = await this.api.create({ id: p.id, title: sentTitle, body: sentBody, position: p.position });
        if (r.body !== sentBody || r.title !== sentTitle) this.conflict(p, r);
        else this.adoptReply(p, r, sentBody, sentTitle);
      } else if (textDirty(p)) {
        const changes: { title?: string; body?: string; position?: number; expected_rev: number } = { expected_rev: p.rev };
        if (p.body !== p.baseBody) changes.body = sentBody;
        if (p.title !== p.baseTitle) changes.title = sentTitle;
        if (positionDirty(p)) Object.assign(changes, { position: p.position });
        this.adoptReply(p, await this.api.patch(p.id, changes), sentBody, sentTitle);
      } else if (positionDirty(p)) {
        const r = await this.api.patch(p.id, { position: p.position });
        p.rev = r.rev;
        p.serverPosition = r.position;
      } else {
        await this.syncState(p);
      }
      this.finish(p);
      return "ok";
    } catch (e) {
      return this.failed(p, e);
    }
  }

  private async syncState(p: LocalPad) {
    if (p.state === "deleted") {
      await this.api.remove(p.id);
      p.syncedState = "deleted";
    } else if (p.state === "archived") {
      if (p.syncedState === "deleted") p.rev = (await this.api.restore(p.id)).rev;
      else p.rev = (await this.api.archive(p.id)).rev;
      p.syncedState = p.syncedState === "deleted" ? "open" : "archived";
    } else if (p.syncedState === "deleted") {
      p.rev = (await this.api.restore(p.id)).rev;
      p.syncedState = "open";
    } else {
      p.rev = (await this.api.unarchive(p.id)).rev;
      p.syncedState = "open";
    }
  }

  /** The server took this save: remember its revision; what was typed since stays unsaved. */
  private adoptReply(p: LocalPad, r: ServerPad, sentBody: string, sentTitle: string) {
    p.rev = r.rev;
    p.baseBody = sentBody; // what was sent is what the server now holds (it stores text exactly)
    p.baseTitle = sentTitle;
    p.serverPosition = r.position;
    p.syncedState = r.archived_at ? "archived" : "open";
    p.error = undefined;
  }

  private finish(p: LocalPad) {
    p.dirtyAt = textDirty(p) ? (p.dirtyAt ?? this.now()) : null;
    if (p.state !== "open" && p.syncedState === p.state && !textDirty(p)) {
      this.unpersist(p.id); // the server has it: kept in memory only, for Undo
      if (p.state === "deleted") this.pads.delete(p.id);
      this.trimClosed();
    } else {
      this.persist(p);
    }
  }

  private trimClosed() {
    const closed = [...this.pads.values()].filter((p) => p.state !== "open");
    for (const p of closed.slice(0, Math.max(0, closed.length - 20))) this.pads.delete(p.id);
  }

  private failed(p: LocalPad, e: unknown): "ok" | "offline" {
    const status = e instanceof ScratchHttpError ? e.status : undefined;
    if (status === undefined || status >= 500 || status === 401 || status === 403 || status === 408 || status === 429) return "offline";
    if (status === 409 && e instanceof ScratchHttpError) {
      if (e.current) this.conflict(p, e.current);
      else this.reId(p); // deleted in the meantime: this text starts a new pad
      this.finish(p);
      return "ok";
    }
    if (status === 404) {
      if (p.state !== "open") {
        this.pads.delete(p.id);
        this.unpersist(p.id);
      } else {
        p.rev = 0; // purged on the server: put it back from the text kept here
        p.syncedState = "deleted";
        this.persist(p);
      }
      return "ok";
    }
    p.error = e instanceof Error ? e.message : "This pad could not be saved.";
    this.persist(p);
    return "ok";
  }

  /** The server holds another version of this pad than the one this save was based on. */
  private conflict(p: LocalPad, s: ServerPad) {
    const sameText = s.body === p.body && s.title === p.title;
    const untouchedThere = s.body === p.baseBody && s.title === p.baseTitle;
    if (sameText || untouchedThere) {
      // nothing to choose between: only the revision (or archived-ness) moved
      p.rev = s.rev;
      p.syncedState = s.archived_at ? "archived" : "open";
      p.serverPosition = s.position;
      if (sameText) {
        p.baseBody = s.body;
        p.baseTitle = s.title;
      }
      return;
    }
    // keep both: this window's text goes to a new pad, the pad shows what the server holds
    const from = padLabel(p.title, p.body, 24);
    const copy = this.addLocal(p.body, `${from} (other window)`);
    copy.position = p.position + 0.5 * ((this.openPads().find((x) => x.position > p.position && x.id !== copy.id)?.position ?? p.position + 1) - p.position);
    copy.dirtyAt = this.now();
    this.persist(copy);
    p.body = p.baseBody = s.body;
    p.title = p.baseTitle = s.title;
    p.rev = s.rev;
    p.serverPosition = s.position;
    p.syncedState = s.archived_at ? "archived" : "open";
    p.dirtyAt = null;
    if (this.active === p.id) {
      this.active = copy.id;
      this.persistActive();
    }
    this.noticeListeners.forEach((f) => f({ kind: "conflict", from, copyId: copy.id }));
  }

  /** This pad's id is taken by a deleted pad: the text carries on under a new id. */
  private reId(p: LocalPad) {
    const copy = this.addLocal(p.body, p.title);
    copy.position = p.position;
    this.persist(copy);
    if (this.active === p.id) this.active = copy.id;
    this.pads.delete(p.id);
    this.unpersist(p.id);
  }

  // ------------------------------------------------------------------ the other windows
  /** Read the server's pads: new ones appear, pads nobody here touched are brought up to date. */
  async refresh(): Promise<void> {
    let list: ServerPad[];
    try {
      list = await this.api.list();
    } catch {
      this.loaded = true;
      this.emit();
      return;
    }
    const ids = new Set(list.map((s) => s.id));
    for (const s of list) {
      const l = this.pads.get(s.id);
      if (!l) {
        this.addFromServer(s, false);
      } else if (l.state === "open" && s.rev > l.rev && !textDirty(l) && this.inflight !== l.id && l.rev > 0) {
        this.takeServerCopy(l, s);
      }
    }
    for (const l of [...this.pads.values()]) {
      if (l.state !== "open" || l.rev === 0 || ids.has(l.id) || textDirty(l) || this.inflight === l.id) continue;
      this.pads.delete(l.id); // archived or deleted in another window
      this.unpersist(l.id);
    }
    if (list.length > 0) {
      for (const l of [...this.pads.values()]) {
        if (l.rev === 0 && isBlank(l) && l.state === "open" && this.openPads().length > 1) {
          this.pads.delete(l.id); // the empty pad made while the server was not read yet
          this.unpersist(l.id);
        }
      }
    }
    if (this.openPads().length === 0) this.addLocal("", "");
    this.loaded = true;
    this.emit();
    void this.pump();
  }

  private takeServerCopy(l: LocalPad, s: ServerPad) {
    l.body = l.baseBody = s.body;
    l.title = l.baseTitle = s.title;
    l.rev = s.rev;
    l.position = l.serverPosition = s.position;
    l.syncedState = s.archived_at ? "archived" : "open";
    l.dirtyAt = null;
    this.persist(l);
  }

  /** Another tab of this browser changed the local record of a pad. Only saved, settled copies are taken over. */
  onStorage(key: string | null, value: string | null) {
    if (!key?.startsWith(this.prefix + "pad.")) {
      if (key === null) void this.refresh();
      return;
    }
    const id = key.slice((this.prefix + "pad.").length);
    const l = this.pads.get(id);
    if (value === null) {
      // the other tab closed it and the server has it
      if (l && l.state === "open" && l.rev > 0 && !textDirty(l) && this.inflight !== id && this.openPads().length > 1) {
        this.pads.delete(id);
        if (this.active === id) this.active = this.openPads()[0]?.id ?? "";
        this.emit();
      }
      return;
    }
    const other = parsePad(value);
    if (!other || other.state !== "open" || other.rev === 0 || textDirty(other)) return;
    if (!l) {
      this.pads.set(id, other);
      this.emit();
    } else if (l.state === "open" && other.rev > l.rev && !textDirty(l) && this.inflight !== id) {
      this.takeServerCopy(l, { id, title: other.title, body: other.body, position: other.position, rev: other.rev, archived_at: null, created_at: "", updated_at: "" });
      this.emit();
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
    return {
      id: p.id,
      title: typeof p.title === "string" ? p.title : "",
      body: p.body,
      position: typeof p.position === "number" ? p.position : 0,
      rev: typeof p.rev === "number" ? p.rev : 0,
      baseBody: p.baseBody === null ? p.body : typeof p.baseBody === "string" ? p.baseBody : "",
      baseTitle: typeof p.baseTitle === "string" ? p.baseTitle : "",
      serverPosition: typeof p.serverPosition === "number" ? p.serverPosition : null,
      state: p.state === "archived" || p.state === "deleted" ? p.state : "open",
      syncedState: p.syncedState === "archived" || p.syncedState === "open" ? p.syncedState : "deleted",
      dirtyAt: typeof p.dirtyAt === "number" ? p.dirtyAt : null,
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
