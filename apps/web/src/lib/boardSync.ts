/** Saving a board: batched, conflict-aware, and never stuck on one bad item (no React). */
import { type BoardItem } from "./board";

export type SaveStatus = "saved" | "dirty" | "saving" | "error";

export interface ChangesResult {
  version: number;
  revisions: Record<string, string>;
  dropped: string[];
  rejected: { id: string; reason: string }[];
  /** Edited here but deleted elsewhere (the server never re-creates them). */
  gone?: string[];
  /** Items whose stored state now includes other editors' changes: show these. */
  merged?: BoardItem[];
}
export interface Conflict {
  id: string;
  current: BoardItem;
  fields?: string[];
}
/** What the transport throws for an HTTP error (see ApiError); a 409 may carry the current items. */
export interface SendError extends Error {
  status?: number;
  conflicts?: Conflict[];
}
export type Send = (upserts: Record<string, unknown>[], deletes: string[]) => Promise<ChangesResult>;

/** A text edit that collided with somebody else's edit of the same item. Nothing of `mine` is discarded. */
export interface ConflictPair {
  mine: BoardItem;
  theirs: BoardItem;
  fields: string[];
}

export interface SyncEvents {
  status: (s: SaveStatus) => void;
  /** The same item's text was changed here and elsewhere: keep both (see `conflictCopy`). */
  conflict: (list: ConflictPair[]) => void;
  /** Items whose saved state includes edits from another tab (merged on the server). */
  merged: (items: BoardItem[]) => void;
  /** Arrows/cards that no longer have a target and similar server clean-ups. */
  dropped: (ids: string[]) => void;
  /** Items edited here that were deleted elsewhere (kept in memory so they can be restored). */
  gone: (items: BoardItem[]) => void;
  /** Items the server refused; they stay on screen but were not saved. */
  rejected: (list: { id: string; reason: string }[]) => void;
  /** A save could not be made at all (offline, locked, server error): changes are kept to retry. */
  failed: (e: SendError) => void;
}

export const FIELDS = ["kind", "x", "y", "w", "h", "z", "text", "color", "style", "ref_type", "ref_id", "from_id", "to_id"] as const;
type Field = (typeof FIELDS)[number];
/** The server takes at most this many changed items per request (it allows more; this keeps each save quick). */
export const CHUNK = 500;

// Field-level three-way merge — the same rules as ppos.application.boards (see the comment there).
// base = the value the editor last saw, current = what the server has, new = what this editor wants.
const CONTENT: ReadonlySet<string> = new Set(["kind", "text", "ref_type", "ref_id", "from_id", "to_id"]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function mergeStyle(base: Record<string, unknown>, current: Record<string, unknown>, next: Record<string, unknown>): Record<string, unknown> {
  const out = { ...current };
  for (const key of new Set([...Object.keys(base), ...Object.keys(next)])) {
    const b = base[key];
    const n = next[key];
    if (same(b, n)) continue;
    if (key === "votes" && [b ?? 0, n ?? 0, out[key] ?? 0].every((v) => typeof v === "number")) {
      const total = Math.max(0, Math.trunc(((out[key] as number) ?? 0) + ((n as number) ?? 0) - ((b as number) ?? 0)));
      if (total) out[key] = total;
      else delete out[key];
    } else if (n === undefined || n === null) delete out[key];
    else out[key] = n;
  }
  return out;
}

/** Merge the changed fields `values` (with the `baseValues` they were based on) onto `current`. */
export function mergeFields(current: BoardItem, values: Partial<Record<Field, unknown>>, baseValues: Partial<Record<Field, unknown>> | undefined): { set: Partial<BoardItem>; clash: string[] } {
  const set: Record<string, unknown> = {};
  const clash: string[] = [];
  for (const k of Object.keys(values) as Field[]) {
    const nv = values[k];
    const cur = current[k];
    if (same(cur, nv)) continue;
    if (!baseValues || !(k in baseValues)) {
      if (CONTENT.has(k)) clash.push(k);
      else set[k] = nv;
      continue;
    }
    const bv = baseValues[k];
    if (k === "style") set[k] = mergeStyle((bv ?? {}) as Record<string, unknown>, (cur ?? {}) as Record<string, unknown>, (nv ?? {}) as Record<string, unknown>);
    else if (same(cur, bv) || !CONTENT.has(k)) set[k] = nv;
    else clash.push(k);
  }
  return { set: set as Partial<BoardItem>, clash };
}

/** Only what differs from the last saved copy, with the values it had then, plus the revision. A new item goes whole. */
export function patchOf(item: BoardItem, base: { rev: string; item: BoardItem } | undefined): Record<string, unknown> {
  const full: Record<string, unknown> = { id: item.id };
  for (const k of FIELDS) full[k] = item[k];
  if (!base) return full;
  const out: Record<string, unknown> = { id: item.id, base: base.rev };
  const baseValues: Record<string, unknown> = {};
  for (const k of FIELDS)
    if (!same(item[k], base.item[k])) {
      out[k] = item[k];
      baseValues[k] = base.item[k];
    }
  out.base_values = baseValues;
  return out;
}

/** Where a copy of the user's version goes when their text collides with someone else's: right of the original. */
export function conflictCopy(mine: BoardItem, theirs: BoardItem, id: string, z: number): BoardItem {
  const { updated_at: _rev, ...rest } = mine;
  return { ...rest, id, x: theirs.x + theirs.w + 16, y: theirs.y, z };
}

const kindRank = (i: BoardItem | undefined) => (i?.kind === "connector" ? 1 : i?.kind === "comment" ? 2 : 0);
const chunked = <T>(xs: T[], n: number): T[][] => {
  const out: T[][] = [];
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n));
  return out;
};

export interface BaseEntry {
  rev: string;
  item: BoardItem;
}

export class BoardSync {
  up = new Set<string>();
  del = new Set<string>();
  /** Ids in the save that is running right now (also worth keeping if the page closes mid-save). */
  sending = new Set<string>();
  version = 0;
  /** The last copy of each item the server confirmed, with its revision. */
  private base = new Map<string, BaseEntry>();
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
  /** Forget that the server has this item (it was deleted elsewhere): the next save sends it whole. */
  forget(id: string) {
    this.base.delete(id);
  }
  baseOf(id: string) {
    return this.base.get(id);
  }
  get dirty() {
    return this.up.size + this.del.size > 0;
  }
  /** What the browser keeps until the server has it: the unsaved items with their bases, and deletions. */
  outbox(items: BoardItem[]): Outbox {
    const byId = new Map(items.map((i) => [i.id, i]));
    const ids = new Set([...this.up, ...this.sending]);
    const up: OutboxEntry[] = [];
    for (const id of ids) {
      const item = byId.get(id);
      if (item) up.push({ item, base: this.base.get(id) ?? null });
    }
    const del = [...this.del].filter((id) => !byId.has(id)).map((id) => ({ id, rev: this.base.get(id)?.rev ?? null }));
    return { v: 2, at: Date.now(), up, del };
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
    // arrows and comments last: their ends must already be on the server when they arrive
    const ids = [...up].filter((id) => byId.has(id)).sort((a, b) => kindRank(byId.get(a)) - kindRank(byId.get(b)));
    const deletes = [...del].filter((id) => !byId.has(id));
    this.ev.status("saving");
    this.sending = new Set(ids);
    const parts = chunked(ids, CHUNK).map((c) => ({ ids: c, deletes: [] as string[] }));
    chunked(deletes, CHUNK).forEach((d, n) => (parts[n] ? (parts[n]!.deletes = d) : parts.push({ ids: [], deletes: d })));
    for (let n = 0; n < parts.length; n++) {
      const failed = await this.sendPart(parts[n]!.ids, parts[n]!.deletes, byId);
      if (failed) {
        // keep this and every later part for the next try
        this.sending = new Set();
        for (const p of parts.slice(n)) {
          for (const id of p.ids) this.up.add(id);
          for (const id of p.deletes) this.del.add(id);
        }
        this.ev.status("error");
        this.ev.failed(failed);
        return;
      }
    }
    this.done();
  }

  /** One request's worth. Returns an error when the whole part must be retried later. */
  private async sendPart(idsIn: string[], deletes: string[], byId: Map<string, BoardItem>): Promise<SendError | undefined> {
    let ids = idsIn;
    for (let attempt = 0; attempt < 4; attempt++) {
      const sent = new Map(ids.map((id) => [id, byId.get(id)!]));
      try {
        const res = await this.send(ids.map((id) => patchOf(sent.get(id)!, this.base.get(id))), deletes);
        this.confirm(sent, res);
        this.report(sent, res);
        return undefined;
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          // the same text was changed elsewhere: take their copy, keep ours as a copy, save the rest
          const pairs: ConflictPair[] = err.conflicts.filter((c) => byId.has(c.id)).map((c) => ({ mine: byId.get(c.id)!, theirs: c.current, fields: c.fields ?? [] }));
          const gone = new Set(err.conflicts.map((c) => c.id));
          this.acceptServer(err.conflicts.map((c) => c.current));
          if (pairs.length) this.ev.conflict(pairs);
          ids = ids.filter((id) => !gone.has(id));
          if (!ids.length && !deletes.length) return undefined;
          continue;
        }
        if (err.status && err.status >= 400 && err.status < 500 && ![401, 404, 408, 423, 429].includes(err.status)) {
          // one bad item must not block the others: send this part's items one by one
          return this.oneByOne(sent, deletes);
        }
        return err;
      }
    }
    return Object.assign(new Error("this board keeps changing elsewhere — try again in a moment"), { status: 0 }) as SendError;
  }

  private report(sent: Map<string, BoardItem>, res: ChangesResult) {
    const gone = new Set(res.gone ?? []);
    const goneItems = [...gone].map((id) => sent.get(id)).filter((i): i is BoardItem => !!i);
    for (const id of gone) this.base.delete(id);
    const dropped = (res.dropped ?? []).filter((id) => !gone.has(id));
    if (goneItems.length) this.ev.gone(goneItems);
    if (dropped.length) this.ev.dropped(dropped);
    if (res.rejected?.length) this.ev.rejected(res.rejected);
    if (res.merged?.length) this.ev.merged(res.merged);
  }

  private async oneByOne(sent: Map<string, BoardItem>, deletes: string[]): Promise<SendError | undefined> {
    const bad: { id: string; reason: string }[] = [];
    let first: SendError | undefined;
    const tries: [string[], string[]][] = [...sent.keys()].map((id) => [[id], []]);
    if (deletes.length) tries.push([[], deletes]);
    for (const [ids, dels] of tries) {
      try {
        const one = new Map(ids.map((id) => [id, sent.get(id)!]));
        const res = await this.send(ids.map((id) => patchOf(sent.get(id)!, this.base.get(id))), dels);
        this.confirm(one, res);
        this.report(one, { ...res, rejected: [] });
        bad.push(...(res.rejected ?? []));
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          const pairs: ConflictPair[] = err.conflicts.map((c) => ({ mine: sent.get(c.id)!, theirs: c.current, fields: c.fields ?? [] })).filter((p) => p.mine);
          this.acceptServer(err.conflicts.map((c) => c.current));
          if (pairs.length) this.ev.conflict(pairs);
        } else if (err.status && err.status >= 400 && err.status < 500 && ![401, 404, 423, 429].includes(err.status)) {
          for (const id of ids) bad.push({ id, reason: err.message });
        } else {
          first = first ?? err;
          for (const id of ids) this.up.add(id);
          for (const id of dels) this.del.add(id);
        }
      }
    }
    if (bad.length) this.ev.rejected(bad);
    return first;
  }

  private confirm(sent: Map<string, BoardItem>, res: ChangesResult) {
    for (const [id, item] of sent) {
      const rev = res.revisions?.[id];
      if (rev) this.base.set(id, { rev, item: { ...item, updated_at: rev } });
    }
    for (const m of res.merged ?? []) if (m.updated_at) this.base.set(m.id, { rev: m.updated_at, item: m });
    this.version = res.version;
  }

  private done() {
    this.sending = new Set();
    this.ev.status(this.dirty ? "dirty" : "saved");
  }
}

// ---- keeping edits across a quick reload, a crash or a server outage: a copy in this browser until the server has them

const OUTBOX = "ppos-board-outbox:";
const OUTBOX_MAX = 3_000_000; // characters; localStorage holds about 5 MB per site
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

/** An unsaved item with the copy the server last confirmed (null: the item is new). */
export interface OutboxEntry {
  item: BoardItem;
  base: BaseEntry | null;
}
export interface Outbox {
  v: 2;
  at: number;
  up: OutboxEntry[];
  del: { id: string; rev: string | null }[];
}

/** Write the outbox, or remove it when there is nothing unsaved (or it is too big to keep: never leave an older one behind). */
export function saveOutbox(boardId: string, box: Outbox | null, store: Store = localStorage) {
  try {
    if (!box || (!box.up.length && !box.del.length)) return store.removeItem(OUTBOX + boardId);
    const raw = JSON.stringify(box);
    if (raw.length > OUTBOX_MAX) store.removeItem(OUTBOX + boardId);
    else store.setItem(OUTBOX + boardId, raw);
  } catch {
    /* storage unavailable or full: the network save is still tried */
  }
}
export function takeOutbox(boardId: string, store: Store = localStorage): Outbox | null {
  try {
    const raw = store.getItem(OUTBOX + boardId);
    store.removeItem(OUTBOX + boardId);
    if (!raw) return null;
    const v = JSON.parse(raw) as Partial<Outbox>;
    if (v.v !== 2 || !Array.isArray(v.up) || !Array.isArray(v.del)) return null; // an older format has no bases: it cannot be merged safely
    return v as Outbox;
  } catch {
    return null;
  }
}

export interface Replay {
  items: BoardItem[];
  /** Still to send. */
  up: Set<string>;
  del: Set<string>;
  /** Text collided with a newer edit elsewhere: the server copy stays, `mine` goes into a copy. */
  conflicts: ConflictPair[];
  /** Edited before the page closed, but deleted elsewhere since. */
  deletedElsewhere: BoardItem[];
  /** How many replayed edits actually differ from what the server has. */
  changed: number;
}

/** Put a saved outbox back on top of the server's current items through the same field merge as a live save. Nothing is
 *  overwritten blindly and nothing deleted elsewhere is re-created. */
export function replayOutbox(server: BoardItem[], box: Outbox): Replay {
  const byId = new Map(server.map((i) => [i.id, i]));
  const r: Replay = { items: server, up: new Set(), del: new Set(), conflicts: [], deletedElsewhere: [], changed: 0 };
  const out = new Map(byId);
  for (const { item: mine, base } of box.up) {
    const cur = byId.get(mine.id);
    if (!base) {
      if (!cur) {
        out.set(mine.id, mine); // a new item the server never got
        r.up.add(mine.id);
        r.changed++;
      }
      continue; // the server has it already (the page's last save landed)
    }
    if (!cur) {
      r.deletedElsewhere.push(mine);
      continue;
    }
    const values: Partial<Record<Field, unknown>> = {};
    const baseValues: Partial<Record<Field, unknown>> = {};
    for (const k of FIELDS)
      if (!same(mine[k], base.item[k])) {
        values[k] = mine[k];
        baseValues[k] = base.item[k];
      }
    const { set, clash } = mergeFields(cur, values, baseValues);
    if (clash.length) {
      r.conflicts.push({ mine, theirs: cur, fields: clash });
      continue;
    }
    if (!Object.keys(set).length) continue; // nothing differs: it was saved
    out.set(cur.id, { ...cur, ...set });
    r.up.add(cur.id);
    r.changed++;
  }
  for (const d of box.del) {
    const cur = byId.get(d.id);
    if (!cur) continue;
    if (d.rev && cur.updated_at && d.rev !== cur.updated_at) continue; // somebody changed it since: keep their version
    out.delete(d.id);
    r.del.add(d.id);
    r.changed++;
  }
  r.items = [...out.values()];
  return r;
}
