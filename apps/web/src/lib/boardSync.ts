/** Saving a board: batched, conflict-aware, and never stuck on one bad item (no React). */
import { type BoardItem } from "./board";

export type SaveStatus = "saved" | "dirty" | "saving" | "error";

export interface ChangesResult {
  version: number;
  revisions: Record<string, string>;
  dropped: string[];
  rejected: { id: string; reason: string }[];
}
export interface Conflict {
  id: string;
  current: BoardItem;
}
/** What the transport throws for an HTTP error (see ApiError); a 409 may carry the current items. */
export interface SendError extends Error {
  status?: number;
  conflicts?: Conflict[];
}
export type Send = (upserts: Record<string, unknown>[], deletes: string[]) => Promise<ChangesResult>;

export interface SyncEvents {
  status: (s: SaveStatus) => void;
  /** Items changed in another tab: show these server copies instead of the local ones. */
  conflict: (current: BoardItem[]) => void;
  /** Items that no longer exist on the server (deleted elsewhere, or an arrow/card whose target is gone). */
  dropped: (ids: string[]) => void;
  /** Items the server refused; they stay on screen but were not saved. */
  rejected: (list: { id: string; reason: string }[]) => void;
  /** A save could not be made at all (offline, locked, server error): changes are kept to retry. */
  failed: (e: SendError) => void;
}

const FIELDS = ["kind", "x", "y", "w", "h", "z", "text", "color", "style", "ref_type", "ref_id", "from_id", "to_id"] as const;

/** Only what differs from the last saved copy, plus the id and the revision it was based on. A new item goes whole. */
export function patchOf(item: BoardItem, base: { rev: string; item: BoardItem } | undefined): Record<string, unknown> {
  const full: Record<string, unknown> = { id: item.id };
  for (const k of FIELDS) full[k] = item[k];
  if (!base) return full;
  const out: Record<string, unknown> = { id: item.id, base: base.rev };
  for (const k of FIELDS) if (JSON.stringify(item[k]) !== JSON.stringify(base.item[k])) out[k] = item[k];
  return out;
}

export class BoardSync {
  up = new Set<string>();
  del = new Set<string>();
  /** Ids in the save that is running right now (also worth keeping if the page closes mid-save). */
  sending = new Set<string>();
  version = 0;
  /** The last copy of each item the server confirmed, with its revision. */
  private base = new Map<string, { rev: string; item: BoardItem }>();
  private chain: Promise<void> = Promise.resolve();

  constructor(
    private send: Send,
    private items: () => BoardItem[],
    private ev: SyncEvents,
  ) {}

  /** The board was (re)loaded from the server: these are now the known-saved copies. */
  reset(items: BoardItem[], version: number) {
    this.base = new Map(items.filter((i) => i.updated_at).map((i) => [i.id, { rev: i.updated_at!, item: i }]));
    this.version = version;
  }
  acceptServer(items: BoardItem[]) {
    for (const i of items) {
      if (i.updated_at) this.base.set(i.id, { rev: i.updated_at, item: i });
      this.up.delete(i.id);
    }
  }
  baseOf(id: string) {
    return this.base.get(id);
  }
  get dirty() {
    return this.up.size + this.del.size > 0;
  }
  /** Run the next save after the ones already running (they never overlap, and keep their order). */
  settle(): Promise<void> {
    this.chain = this.chain.then(() => this.run());
    return this.chain;
  }

  private async run() {
    const up = this.up;
    const del = this.del;
    if (!up.size && !del.size) return;
    this.up = new Set();
    this.del = new Set();
    const byId = new Map(this.items().map((i) => [i.id, i]));
    let ids = [...up].filter((id) => byId.has(id));
    const deletes = [...del].filter((id) => !byId.has(id));
    this.ev.status("saving");
    this.sending = new Set(ids);
    const restore = () => {
      this.sending = new Set();
      for (const id of ids) this.up.add(id);
      for (const id of deletes) this.del.add(id);
    };
    for (let attempt = 0; attempt < 4; attempt++) {
      const sent = new Map(ids.map((id) => [id, byId.get(id)!]));
      try {
        const res = await this.send(ids.map((id) => patchOf(sent.get(id)!, this.base.get(id))), deletes);
        this.confirm(sent, res);
        if (res.dropped?.length) this.ev.dropped(res.dropped);
        if (res.rejected?.length) this.ev.rejected(res.rejected);
        return this.done();
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          // somebody else changed these: take their version, keep saving the rest
          const theirs = err.conflicts.map((c) => c.current);
          const gone = new Set(theirs.map((i) => i.id));
          this.acceptServer(theirs);
          this.ev.conflict(theirs);
          ids = ids.filter((id) => !gone.has(id));
          if (!ids.length && !deletes.length) return this.done();
          continue;
        }
        if (err.status && err.status >= 400 && err.status < 500 && ![401, 404, 408, 423, 429].includes(err.status)) {
          // one bad item must not block the others: send them one by one
          return this.oneByOne(sent, deletes);
        }
        restore();
        this.ev.status("error");
        this.ev.failed(err);
        return;
      }
    }
    restore();
    this.ev.status("error");
    this.ev.failed(new Error("this board keeps changing elsewhere — try again in a moment"));
  }

  private async oneByOne(sent: Map<string, BoardItem>, deletes: string[]) {
    const bad: { id: string; reason: string }[] = [];
    const goneIds: string[] = [];
    let first: SendError | undefined;
    const tries: [string[], string[]][] = [...sent.keys()].map((id) => [[id], []]);
    if (deletes.length) tries.push([[], deletes]);
    for (const [ids, dels] of tries) {
      try {
        const one = new Map(ids.map((id) => [id, sent.get(id)!]));
        const res = await this.send(ids.map((id) => patchOf(sent.get(id)!, this.base.get(id))), dels);
        this.confirm(one, res);
        goneIds.push(...(res.dropped ?? []));
        bad.push(...(res.rejected ?? []));
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          const theirs = err.conflicts.map((c) => c.current);
          this.acceptServer(theirs);
          this.ev.conflict(theirs);
        } else if (err.status && err.status >= 400 && err.status < 500 && ![401, 404, 423, 429].includes(err.status)) {
          for (const id of ids) bad.push({ id, reason: err.message });
        } else {
          first = first ?? err;
          for (const id of ids) this.up.add(id);
          for (const id of dels) this.del.add(id);
        }
      }
    }
    if (goneIds.length) this.ev.dropped(goneIds);
    if (bad.length) this.ev.rejected(bad);
    if (first) {
      this.ev.status("error");
      this.ev.failed(first);
    } else this.done();
  }

  private confirm(sent: Map<string, BoardItem>, res: ChangesResult) {
    for (const [id, item] of sent) {
      const rev = res.revisions?.[id];
      if (rev) this.base.set(id, { rev, item: { ...item, updated_at: rev } });
    }
    this.version = res.version;
  }

  private done() {
    this.sending = new Set();
    this.ev.status(this.dirty ? "dirty" : "saved");
  }
}

// ---- keeping edits across a quick reload: a copy in this browser until the server has them

const OUTBOX = "ppos-board-outbox:";
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

export function saveOutbox(boardId: string, up: BoardItem[], del: string[], store: Store = localStorage) {
  try {
    if (!up.length && !del.length) store.removeItem(OUTBOX + boardId);
    else if (up.length < 500) store.setItem(OUTBOX + boardId, JSON.stringify({ up, del }));
  } catch {
    /* storage unavailable: the network save is still tried */
  }
}
export function takeOutbox(boardId: string, store: Store = localStorage): { up: BoardItem[]; del: string[] } | null {
  try {
    const raw = store.getItem(OUTBOX + boardId);
    store.removeItem(OUTBOX + boardId);
    if (!raw) return null;
    const v = JSON.parse(raw) as { up?: BoardItem[]; del?: string[] };
    return { up: Array.isArray(v.up) ? v.up : [], del: Array.isArray(v.del) ? v.del : [] };
  } catch {
    return null;
  }
}
/** Apply a saved outbox on top of what the server has: newer local edits win, items deleted here stay deleted. */
export function applyOutbox(items: BoardItem[], box: { up: BoardItem[]; del: string[] }): BoardItem[] {
  const del = new Set(box.del);
  const byId = new Map(items.filter((i) => !del.has(i.id)).map((i) => [i.id, i]));
  for (const u of box.up) byId.set(u.id, { ...u, updated_at: byId.get(u.id)?.updated_at ?? u.updated_at });
  return [...byId.values()];
}
