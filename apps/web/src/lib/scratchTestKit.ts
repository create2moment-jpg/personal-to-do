/** Test doubles for the Scratchpad saver: a browser storage and a small server with the real server's rules. */
import { type ScratchApi, ScratchHttpError, type ServerPad } from "./scratchApi";
import type { StorageLike } from "./scratchStore";

export class MemStorage implements StorageLike {
  data = new Map<string, string>();
  full = false;
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full) throw new Error("QuotaExceededError");
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

type Row = ServerPad & { deleted?: boolean };

/** Revisions, stamps, 409 with the current pad, idempotent create, archive / delete / restore, backups. */
export class FakeServer {
  pads = new Map<string, Row>();
  down = false;
  /** The next write(s) are applied but their answer is lost (the client sees a network error). */
  loseReplies = 0;
  /** Pads whose saves answer 500. */
  broken = new Set<string>();
  /** Pads whose saves are refused as too large (422). */
  tooLarge = new Set<string>();
  log: string[] = [];
  inflight = 0;
  maxParallel = 0;
  private n = 0;
  private stampN = 0;
  delayMs = 5;
  epochN = 0;

  private stamp() {
    return `s${++this.stampN}`;
  }
  private guard<T>(f: () => T, write = false): Promise<T> {
    this.inflight++;
    this.maxParallel = Math.max(this.maxParallel, this.inflight);
    return new Promise<T>((res, rej) =>
      setTimeout(() => {
        this.inflight--;
        if (this.down) return rej(new ScratchHttpError(undefined, "network"));
        try {
          const r = f();
          if (write && this.loseReplies > 0) {
            this.loseReplies--;
            return rej(new ScratchHttpError(undefined, "lost answer"));
          }
          res(r);
        } catch (e) {
          rej(e);
        }
      }, this.delayMs),
    );
  }
  private live(id: string): Row {
    const p = this.pads.get(id);
    if (!p || p.deleted) throw new ScratchHttpError(404, "gone");
    return p;
  }
  private check(p: Row, e?: { expected_rev?: number; expected_stamp?: string }) {
    if (this.broken.has(p.id)) throw new ScratchHttpError(500, "boom");
    if (this.tooLarge.has(p.id)) throw new ScratchHttpError(422, "This pad is too large to save");
    if (e && ((e.expected_rev !== undefined && e.expected_rev !== p.rev) || (e.expected_stamp !== undefined && e.expected_stamp !== p.updated_at))) throw new ScratchHttpError(409, "changed", { ...p });
  }
  private touch(p: Row) {
    p.rev += 1;
    p.updated_at = this.stamp();
  }

  api: ScratchApi = {
    list: () => this.guard(() => [...this.pads.values()].filter((p) => !p.deleted && !p.archived_at).map((p) => ({ ...p }))),
    state: (id) =>
      this.guard(() => {
        const p = this.pads.get(id);
        const state = !p ? "missing" : p.deleted ? "deleted" : p.archived_at ? "archived" : "open";
        return { state, rev: p?.rev ?? 0, updated_at: p?.updated_at ?? null } as const;
      }),
    create: (pad, keepalive) =>
      this.guard(() => {
        this.log.push(`create ${pad.id}${keepalive ? " keepalive" : ""}`);
        if (this.broken.has(pad.id)) throw new ScratchHttpError(500, "boom");
        const have = this.pads.get(pad.id);
        if (have?.deleted) throw new ScratchHttpError(409, "deleted");
        if (have) return { ...have };
        const p: Row = { id: pad.id, title: pad.title, body: pad.body, position: pad.position ?? ++this.n, created_at: "", updated_at: this.stamp(), archived_at: null, rev: 1 };
        this.pads.set(p.id, p);
        return { ...p };
      }, true),
    patch: (id, c, keepalive) =>
      this.guard(() => {
        this.log.push(`patch ${id}${keepalive ? " keepalive" : ""} ${JSON.stringify(c).slice(0, 60)}`);
        const p = this.live(id);
        this.check(p, c);
        if ((c.body !== undefined && c.body !== p.body) || (c.title !== undefined && c.title !== p.title)) {
          if (c.body !== undefined) p.body = c.body;
          if (c.title !== undefined) p.title = c.title;
          p.archived_at = null;
          this.touch(p);
        }
        if (c.position !== undefined) p.position = c.position;
        return { ...p };
      }, true),
    archive: (id, e) =>
      this.guard(() => {
        const p = this.live(id);
        this.check(p, e);
        p.archived_at = "x";
        this.touch(p);
        return { ...p };
      }, true),
    unarchive: (id, e) =>
      this.guard(() => {
        const p = this.live(id);
        this.check(p, e);
        p.archived_at = null;
        this.touch(p);
        return { ...p };
      }, true),
    epoch: () => this.guard(() => this.epochN),
    remove: (id) => this.guard(() => void (this.live(id).deleted = true), true),
    restore: (id) =>
      this.guard(() => {
        const p = this.pads.get(id);
        if (!p?.deleted) throw new ScratchHttpError(404, "gone");
        p.deleted = false;
        p.archived_at = null;
        this.touch(p);
        return { ...p };
      }, true),
  };

  /** A copy of everything stored (a backup) and putting it back (restoring an older one). */
  backup(): Map<string, Row> {
    return new Map([...this.pads].map(([k, v]) => [k, { ...v }]));
  }
  restoreBackup(b: Map<string, Row>) {
    this.pads = new Map([...b].map(([k, v]) => [k, { ...v }]));
    this.epochN++;
  }
  /** Every text the server holds, whatever the pad's state (open, archived, in the trash). */
  texts(): string[] {
    return [...this.pads.values()].flatMap((p) => [p.body]);
  }
}
