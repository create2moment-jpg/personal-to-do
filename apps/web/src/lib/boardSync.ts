/** Saving a board: batched, conflict-aware, and never stuck on one bad item (no React). */
import { parseTable, type BoardItem } from "./board";
import type { Keep } from "./boardVersions";

export type SaveStatus = "saved" | "dirty" | "saving" | "error";

export interface ChangesResult {
  version: number;
  /** The board's version before this save: when it is the one this tab last saw, nobody else saved in between. */
  base_version?: number;
  revisions: Record<string, string>;
  dropped: string[];
  rejected: { id: string; reason: string }[];
  /** Edited here but deleted elsewhere (the server never re-creates them). */
  gone?: string[];
  /** Items whose stored state now includes other editors' changes: show these. */
  merged?: BoardItem[];
  /** Undo/redo patches of which the server left a part alone: another tab changed that field since (their change was kept). */
  skipped?: string[];
  /** Deletes the server refused because the item was saved elsewhere after this tab last saw it: their current copies. */
  kept?: BoardItem[];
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
/** `deleteBases`: for each deleted id, the revision this tab last saw (the server keeps an item that was saved after that).
 *  `keep`: what the save is for, when the server should keep the board as it was before as a version. */
export type Send = (upserts: Record<string, unknown>[], deletes: string[], deleteBases?: Record<string, string>, keep?: Keep) => Promise<ChangesResult>;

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
  /** Items to show now: their saved state includes edits from another tab (merged on the server), already put under what
   *  was typed here since the save began. */
  merged: (items: BoardItem[]) => void;
  /** Items this tab deleted but the server kept, because another tab saved them after this tab last saw them. */
  kept: (items: BoardItem[]) => void;
  /** Arrows/cards that no longer have a target and similar server clean-ups. */
  dropped: (ids: string[]) => void;
  /** Items edited here that were deleted elsewhere (kept in memory so they can be restored). */
  gone: (items: BoardItem[]) => void;
  /** Items the server refused; they stay on screen but were not saved. */
  rejected: (list: { id: string; reason: string }[]) => void;
  /** Part of an undo or redo was not applied by the server because another tab changed that field since. */
  skipped?: (ids: string[]) => void;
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
    } else if (key === "notes" && !same(out[key], b) && !same(out[key], n)) {
      // written in two places: one after the other, as the server joins them
      const both = joinNotes(out[key], n);
      if (both) out[key] = both;
    } else if (n === undefined || n === null) delete out[key];
    else out[key] = n;
  }
  return out;
}

function joinNotes(theirs: unknown, mine: unknown): unknown {
  if (typeof theirs !== "string" || !theirs.trim()) return mine;
  if (typeof mine !== "string" || !mine.trim() || theirs.includes(mine)) return theirs;
  return mine.includes(theirs) ? mine : `${theirs}\n\n${mine}`;
}

/** Cell-wise three-way merge of a table's text (rows by newline, cells by tab): different cells both stay. Null: a real conflict. */
export function mergeTableText(base: string, current: string, next: string): string | null {
  const b = parseTable(base);
  const c = parseTable(current);
  const n = parseTable(next);
  if (b.length !== c.length || b.length !== n.length || b[0]!.length !== c[0]!.length || b[0]!.length !== n[0]!.length) return null;
  const rows: string[][] = [];
  for (let r = 0; r < b.length; r++) {
    const row: string[] = [];
    for (let k = 0; k < b[0]!.length; k++) {
      const [bc, cc, nc] = [b[r]![k]!, c[r]![k]!, n[r]![k]!];
      if (nc === bc || nc === cc) row.push(cc);
      else if (cc === bc) row.push(nc);
      else return null;
    }
    rows.push(row);
  }
  return rows.map((r) => r.join("\t")).join("\n");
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
    else {
      const merged = k === "text" && current.kind === "table" && [bv, cur, nv].every((v) => typeof v === "string" && !v.startsWith("enc1:")) ? mergeTableText(bv as string, cur as string, nv as string) : null;
      if (merged !== null) set[k] = merged;
      else clash.push(k);
    }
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

/** What an undo or redo expects to find on the server for the fields it sets: if another tab changed one since, that field is
 *  left alone (the server skips it). `expect` is the value the step started from, `to` the value it sets. */
export type Guard = Partial<Record<Field, { expect: unknown; to: unknown }>>;

/** Add the `expect` map of a guard to a patch, for the fields the patch still sets to what the step set. */
export function withGuard(patch: Record<string, unknown>, item: BoardItem, guard: Guard | undefined): Record<string, unknown> {
  if (!guard || patch.base === undefined) return patch;
  const expect: Record<string, unknown> = {};
  for (const k of Object.keys(guard) as Field[]) {
    const g = guard[k]!;
    if (!(k in patch)) continue;
    if (k === "style") {
      const want = (g.expect ?? {}) as Record<string, unknown>;
      const to = (g.to ?? {}) as Record<string, unknown>;
      const cur = (item.style ?? {}) as Record<string, unknown>;
      const keys = Object.keys(want).filter((key) => same(cur[key], to[key]));
      if (keys.length) expect.style = Object.fromEntries(keys.map((key) => [key, want[key] ?? null]));
    } else if (same(item[k], g.to)) expect[k] = g.expect ?? null;
  }
  return Object.keys(expect).length ? { ...patch, expect } : patch;
}

/** Where a copy of the user's version goes when their text collides with someone else's: right of the original. */
export function conflictCopy(mine: BoardItem, theirs: BoardItem, id: string, z: number): BoardItem {
  const { updated_at: _rev, ...rest } = mine;
  // a copy does not count the dots twice, and is no part of a drawing (whose text it must not carry off)
  const { votes: _votes, draw: _draw, drawName: _name, drawSrc: _text, ...style } = rest.style;
  return { ...rest, style, id, x: theirs.x + theirs.w + 16, y: theirs.y, z };
}

/** The fields where an item sent whole and the server's copy must agree for the copy to be our own earlier send. */
const CONTENT_ONLY = ["kind", "text", "ref_type", "ref_id", "from_id", "to_id"] as const;
export const kindRank = (i: BoardItem | undefined) => (i?.kind === "connector" ? 1 : i?.kind === "comment" ? 2 : 0);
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
  /** What the next save is for (Tidy, a drawing, bringing back a version). */
  keep: Keep | undefined;
  /** Ids in the save that is running right now (also worth keeping if the page closes mid-save). */
  sending = new Set<string>();
  /** The deletes in that save, with the revision this tab last saw of each (they are part of the browser's copy until answered). */
  private sendingDel = new Map<string, string | null>();
  /** The last board version this tab has loaded (what the poll compares): a save of ours advances it only when nobody else saved in between. */
  version = 0;
  /** The last copy of each item the server confirmed, with its revision. */
  private base = new Map<string, BaseEntry>();
  /** Items sent whole (no revision yet) whose answer has not come back: the server may or may not have them. */
  private unconfirmed = new Map<string, BoardItem[]>();
  /** The base an item had before the answer of its latest save replaced it: what an open text box was started from. */
  private prior = new Map<string, BaseEntry>();
  /** What this tab last sent for an item whose answer has not been seen: the server may already hold exactly that. */
  private inflight = new Map<string, BoardItem>();
  /** How many times in a row a refused delete was sent again because only a move, vote or colour had changed. */
  private keptRetries = 0;
  private chain: Promise<void> = Promise.resolve();
  /** Undo/redo steps whose fields must not overwrite what another tab saved meanwhile (until the item is saved). */
  private guards = new Map<string, Guard>();
  /** Is a text box open on this item? Its text on screen is not replaced under the editor (see `reconcile`). */
  isOpen: (id: string) => boolean = () => false;

  constructor(
    private send: Send,
    private items: () => BoardItem[],
    private ev: SyncEvents,
  ) {}

  /** The board was (re)loaded from the server: these are now the known-saved copies. */
  reset(items: BoardItem[], version: number) {
    this.base = new Map(items.filter((i) => i.updated_at).map((i) => [i.id, { rev: i.updated_at!, item: i }]));
    for (const id of [...this.unconfirmed.keys()]) if (this.base.has(id)) this.unconfirmed.delete(id);
    this.prior.clear();
    for (const id of [...this.deletedRev.keys()]) if (this.base.has(id)) this.deletedRev.delete(id);
    this.version = version;
  }
  /** The revision this tab last knew for an id it deleted (kept after the delete is confirmed): an undo that re-creates the item
   *  and a redo that deletes it again must still say which revision they saw, or the server cannot tell a stale delete. */
  private deletedRev = new Map<string, string>();
  private revOf(id: string): string | null {
    return this.base.get(id)?.rev ?? this.deletedRev.get(id) ?? null;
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
  /** An undo/redo is about to save these items: the server applies only the fields still as the step found them. */
  guard(guards: Map<string, Guard>) {
    for (const [id, g] of guards) this.guards.set(id, { ...this.guards.get(id), ...g });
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
      if (!item) continue;
      const base = this.base.get(id) ?? null;
      const sent = base ? undefined : this.unconfirmed.get(id);
      up.push(sent?.length ? { item, base, sent } : { item, base });
    }
    const del = [...this.del].filter((id) => !byId.has(id)).map((id) => ({ id, rev: this.revOf(id) }));
    for (const [id, rev] of this.sendingDel) if (!byId.has(id) && !this.del.has(id)) del.push({ id, rev });
    return { v: 2, at: Date.now(), up, del };
  }
  /** The patches of an outbox as the page-close request sends them: an undo's patches keep what they expect to find. */
  keepalivePatches(box: Outbox): Record<string, unknown>[] {
    return box.up.map((e) => withGuard(patchOf(e.item, e.base ?? undefined), e.item, this.guards.get(e.item.id)));
  }
  /** Arrows and comments rank above the rest (a deleted item is no longer on screen: its kind is the one last saved). */
  private kindRankOf(id: string) {
    return kindRank(this.base.get(id)?.item);
  }
  /** Saves asked for so far, and whether one is on its way: see `overtaken`. */
  private saves = 0;
  /** Call before reading the board; ask what it returns once the answer is here. True: a save of this screen was on its
   *  way or set off meanwhile, so the answer may be older than what the server has, and must not replace the screen. */
  overtaken(): () => boolean {
    const before = this.saves;
    const sending = this.sending.size > 0;
    return () => sending || this.saves !== before;
  }
  /** Run the next save after the ones already running (they never overlap, and keep their order). */
  settle(): Promise<void> {
    if (this.dirty) this.saves++; // counted now, not when it starts: an answer can be applied in between
    this.chain = this.chain.then(() => this.run());
    return this.chain;
  }

  private async run(): Promise<void> {
    const up = this.up;
    const del = this.del;
    const keep = this.keep;
    this.keep = undefined;
    if (!up.size && !del.size) return;
    this.up = new Set();
    this.del = new Set();
    const byId = new Map(this.items().map((i) => [i.id, i]));
    // arrows and comments last: their ends must already be on the server when they arrive
    const ids = [...up].filter((id) => byId.has(id)).sort((a, b) => kindRank(byId.get(a)) - kindRank(byId.get(b)));
    // arrows and comments go before what they hang on, so the server never finds an unseen one under an item it is asked to delete
    const deletes = [...del].filter((id) => !byId.has(id)).sort((a, b) => this.kindRankOf(b) - this.kindRankOf(a));
    // What is being sent is known BEFORE "saving" is announced: the status handler writes the browser's copy of the unsaved
    // edits, and that copy must hold them (typed text and deletes) for as long as the request is out.
    this.sending = new Set([...ids, ...deletes]);
    this.sendingDel = new Map(deletes.map((id) => [id, this.revOf(id)]));
    this.ev.status("saving");
    const parts = chunked(ids, CHUNK).map((c) => ({ ids: c, deletes: [] as string[] }));
    chunked(deletes, CHUNK).forEach((d, n) => (parts[n] ? (parts[n]!.deletes = d) : parts.push({ ids: [], deletes: d })));
    for (let n = 0; n < parts.length; n++) {
      const failed = await this.sendPart(parts[n]!.ids, parts[n]!.deletes, byId, n ? undefined : keep);
      if (failed) {
        if (!n) this.keep ??= keep;
        // keep this and every later part for the next try
        this.sending = new Set();
        this.sendingDel = new Map();
        for (const p of parts.slice(n)) {
          for (const id of p.ids) this.up.add(id);
          for (const id of p.deletes) this.del.add(id);
        }
        this.keptRetries = 0;
        this.ev.status("error");
        this.ev.failed(failed);
        return;
      }
    }
    if (this.keptRetries && this.del.size) return this.run(); // refused only over a move, vote or colour: send the delete again
    this.keptRetries = 0;
    this.done();
  }

  /** One request's worth. Returns an error when the whole part must be retried later. */
  private async sendPart(idsIn: string[], deletes: string[], byId: Map<string, BoardItem>, keep?: Keep): Promise<SendError | undefined> {
    let ids = idsIn;
    for (let attempt = 0; attempt < 4; attempt++) {
      const sent = new Map(ids.map((id) => [id, byId.get(id)!]));
      this.noteWhole(sent);
      try {
        const res = await this.send(...this.payload(ids, sent, deletes), ...(keep ? [keep] : []));
        this.confirm(sent, res, deletes);
        this.report(sent, res);
        return undefined;
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          // the same text was changed elsewhere: take their copy, keep ours as a copy, save the rest
          const left = this.conflicted(err.conflicts);
          ids = ids.filter((id) => !left.has(id));
          if (!ids.length && !deletes.length) return undefined;
          continue;
        }
        if (err.status && err.status >= 400 && err.status < 500 && ![401, 404, 408, 423, 429].includes(err.status)) {
          // one bad item must not block the others: send this part's items one by one
          return this.oneByOne(sent, deletes, keep);
        }
        return err;
      }
    }
    return Object.assign(new Error("this board keeps changing elsewhere — try again in a moment"), { status: 0 }) as SendError;
  }

  /** The arguments of one request: the patches (an undo's carry what they expect to find), the deletes and the revisions they were made on. */
  private payload(ids: string[], sent: Map<string, BoardItem>, deletes: string[]): [Record<string, unknown>[], string[], Record<string, string>] {
    const bases: Record<string, string> = {};
    for (const id of deletes) {
      const rev = this.revOf(id);
      if (rev) bases[id] = rev;
    }
    return [ids.map((id) => withGuard(patchOf(sent.get(id)!, this.base.get(id)), sent.get(id)!, this.guards.get(id))), deletes, bases];
  }

  private report(sent: Map<string, BoardItem>, res: ChangesResult) {
    const gone = new Set(res.gone ?? []);
    const goneItems = [...gone].map((id) => sent.get(id)).filter((i): i is BoardItem => !!i);
    for (const id of gone) this.base.delete(id);
    const dropped = (res.dropped ?? []).filter((id) => !gone.has(id));
    if (goneItems.length) this.ev.gone(goneItems);
    if (dropped.length) this.ev.dropped(dropped);
    if (res.rejected?.length) this.ev.rejected(res.rejected);
    if (res.kept?.length) this.ev.kept(res.kept);
    if (res.skipped?.length) this.ev.skipped?.(res.skipped);
    this.reconcile(sent, res.merged ?? []);
  }

  /** The server saved these items together with other tabs' changes. Show the merged copy: the screen and the base must agree,
   *  or the next patch would send the old values again on top of the new base and erase the other tab's work. What was typed
   *  here after the save began goes back on top of the merged copy (the same field merge as the server's). */
  private reconcile(sent: Map<string, BoardItem>, merged: BoardItem[]) {
    if (!merged.length) return;
    const live = new Map(this.items().map((i) => [i.id, i]));
    const show: BoardItem[] = [];
    const pairs: ConflictPair[] = [];
    for (const m of merged) {
      const l = live.get(m.id);
      const s = sent.get(m.id);
      if (!l || !s) continue; // deleted here meanwhile (the delete goes out next)
      const values: Partial<Record<Field, unknown>> = {};
      const baseValues: Partial<Record<Field, unknown>> = {};
      for (const k of FIELDS)
        if (!same(l[k], s[k])) {
          values[k] = l[k];
          baseValues[k] = s[k];
        }
      const { set, clash } = mergeFields(m, values, baseValues);
      if (clash.length) {
        pairs.push({ mine: l, theirs: m, fields: clash }); // the same text was typed here and elsewhere: keep both
        continue;
      }
      let item: BoardItem = { ...m, ...set };
      const prior = this.prior.get(m.id);
      if (this.isOpen(m.id) && !same(item.text, l.text) && prior) {
        // A text box (a sticky's, or a table cell's) is open on it: the text under the editor stays. The base must NOT move on to
        // the merged revision, or the next save would look current to the server and overwrite the other tab's text. It stays on
        // the revision and text the editor started from (the merged copy for every other field), so what is typed there is a
        // three-way merge on the server: the other text is kept, a clash becomes a copy.
        item = { ...item, text: l.text };
        this.base.set(m.id, { rev: prior.rev, item: { ...m, text: prior.item.text } });
      }
      show.push(item);
    }
    if (show.length) this.ev.merged(show);
    if (pairs.length) this.ev.conflict(pairs);
  }

  private async oneByOne(sent: Map<string, BoardItem>, deletes: string[], keep?: Keep): Promise<SendError | undefined> {
    const bad: { id: string; reason: string }[] = [];
    let first: SendError | undefined;
    const tries: [string[], string[]][] = [...sent.keys()].map((id) => [[id], []]);
    if (deletes.length) tries.push([[], deletes]);
    for (const [ids, dels] of tries) {
      try {
        const one = new Map(ids.map((id) => [id, sent.get(id)!]));
        this.noteWhole(one);
        const res = await this.send(...this.payload(ids, sent, dels), ...(keep ? [keep] : [])); // (the server keeps one, not one each)
        this.confirm(one, res, dels);
        this.report(one, { ...res, rejected: [] });
        bad.push(...(res.rejected ?? []));
      } catch (e) {
        const err = e as SendError;
        if (err.status === 409 && err.conflicts?.length) {
          const left = this.conflicted(err.conflicts);
          // an item that only looked like a conflict (our own earlier send) is sent again with its new revision
          const again = ids.filter((id) => !left.has(id));
          if (again.length) {
            try {
              const res = await this.send(...this.payload(again, sent, []));
              this.confirm(new Map(again.map((id) => [id, sent.get(id)!])), res, []);
            } catch {
              for (const id of again) this.up.add(id);
            }
          }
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

  /** Remember what was sent without a revision: if the answer is lost, the next try can tell our own send from somebody else's edit. */
  private noteWhole(sent: Map<string, BoardItem>) {
    for (const [id, item] of sent) this.inflight.set(id, item);
    for (const [id, item] of sent)
      if (!this.base.has(id)) {
        const was = this.unconfirmed.get(id) ?? [];
        if (!was.some((w) => CONTENT_ONLY.every((k) => same(w[k], item[k])))) this.unconfirmed.set(id, [...was.slice(-4), item]);
      }
  }

  /** A 409. The server's copy is taken, and what is typed HERE NOW (not what the save started with) is handed to the screen
   *  to keep. Returns the ids that are settled for this request (the rest are sent again with the new revision). */
  private conflicted(conflicts: Conflict[]): Set<string> {
    const live = new Map(this.items().map((i) => [i.id, i]));
    const pairs: ConflictPair[] = [];
    const settled = new Set<string>();
    const theirsAll: BoardItem[] = [];
    for (const c of conflicts) {
      const was = this.unconfirmed.get(c.id);
      if (was && !this.base.has(c.id) && was.some((w) => CONTENT_ONLY.every((k) => same(w[k], c.current[k])))) {
        // the server only has what this tab sent earlier (the answer was lost): not a conflict, send the rest on top of it
        this.base.set(c.id, { rev: c.current.updated_at ?? "", item: c.current });
        this.unconfirmed.delete(c.id);
        continue;
      }
      settled.add(c.id);
      this.guards.delete(c.id);
      theirsAll.push(c.current);
      const mine = live.get(c.id);
      if (mine) pairs.push({ mine, theirs: c.current, fields: c.fields ?? [] }); // deleted here meanwhile: the delete goes out next
    }
    this.acceptServer(theirsAll);
    this.unconfirmed.forEach((_v, id) => settled.has(id) && this.unconfirmed.delete(id));
    if (pairs.length) this.ev.conflict(pairs);
    return settled;
  }

  private confirm(sent: Map<string, BoardItem>, res: ChangesResult, deletes: string[] = []) {
    for (const [id, item] of sent) {
      const rev = res.revisions?.[id];
      const was = this.base.get(id);
      if (was) this.prior.set(id, was);
      else this.prior.delete(id);
      if (rev) {
        this.base.set(id, { rev, item: { ...item, updated_at: rev } });
        this.unconfirmed.delete(id);
        this.guards.delete(id);
        this.inflight.delete(id);
      }
    }
    const kept = new Set((res.kept ?? []).map((i) => i.id));
    // A delete is refused only when the other tab changed what the item SAYS (text, kind, card, arrow ends) or put something new on
    // it. A move, a vote or a colour change is not worth stopping for: the delete is sent again at once with the new revision.
    if (res.kept?.length && this.keptRetries < 2 && res.kept.every((k) => deletes.includes(k.id) && this.onlyOurs(k))) {
      this.keptRetries++;
      for (const k of res.kept) {
        this.base.set(k.id, { rev: k.updated_at ?? "", item: k });
        this.del.add(k.id);
      }
      res.kept = []; // (the ids stay in `kept` below: they are not gone from the server yet)
    }
    for (const id of deletes) {
      if (kept.has(id)) continue; // the server refused: it has a newer copy of this item
      const was = this.base.get(id)?.rev;
      if (was) this.deletedRev.set(id, was);
      this.base.delete(id); // gone from the server: bringing it back (undo) sends it whole
      this.unconfirmed.delete(id);
      this.inflight.delete(id);
    }
    for (const m of [...(res.merged ?? []), ...(res.kept ?? [])]) if (m.updated_at) this.base.set(m.id, { rev: m.updated_at, item: m });
    // the poll compares with the last version this tab LOADED: our own save moves it on only when nobody else saved in between
    if (res.base_version === undefined || res.base_version === this.version) this.version = res.version;
  }

  /** Does the server's copy say what this tab last saw there (text, kind, card, arrow ends), or what this tab itself sent last? */
  private onlyOurs(now: BoardItem) {
    const likeNow = (o: BoardItem | undefined) => !!o && CONTENT_ONLY.every((k) => same(o[k], now[k]));
    return likeNow(this.base.get(now.id)?.item) || likeNow(this.inflight.get(now.id));
  }

  private done() {
    this.sending = new Set();
    this.sendingDel = new Map();
    this.ev.status(this.dirty ? "dirty" : "saved");
  }
}

// ---- keeping edits across a quick reload, a crash or a server outage: a copy in this browser until the server has them
//
// Every browser tab has its own outbox (`ppos-board-outbox:<board>:<tab>`), so one tab's save can never clear what another
// tab still has unsaved. A tab that closed or crashed leaves its outbox behind; the next tab that opens the board replays
// it through the same field merge (under a short lease, so two live tabs do not both replay it) and removes it only after
// the server has acknowledged the items.

const OUTBOX = "ppos-board-outbox:";
const LEASE = "ppos-board-lease:";
const OUTBOX_MAX = 3_000_000; // characters; localStorage holds about 5 MB per site
export const LEASE_MS = 20_000;
type Store = Pick<Storage, "getItem" | "setItem" | "removeItem"> & Partial<Pick<Storage, "key" | "length">>;

/** An unsaved item with the copy the server last confirmed (null: the item is new). */
export interface OutboxEntry {
  item: BoardItem;
  base: BaseEntry | null;
  /** For a new item: what this tab sent whole without an answer. The server may already have any of these (the answer can be lost). */
  sent?: BoardItem[];
}
export interface Outbox {
  v: 2;
  at: number;
  up: OutboxEntry[];
  del: { id: string; rev: string | null }[];
}

const randomId = () => Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
let tabMemo: string | null = null;
/** This tab's id: it survives a reload (sessionStorage), and is new for every tab. */
export function tabId(): string {
  if (tabMemo) return tabMemo;
  let id = "";
  try {
    id = sessionStorage.getItem("ppos-tab") ?? "";
    if (!id) sessionStorage.setItem("ppos-tab", (id = randomId()));
  } catch {
    /* no session storage: the id lasts as long as this page */
  }
  return (tabMemo = id || randomId());
}
/** A duplicated browser tab copies sessionStorage: if a live page already holds this id, take a new one. */
export async function claimTabId(alive: (tab: string) => Promise<boolean> = tabAlive): Promise<string> {
  const id = tabId();
  if (held.has(id)) return id; // this page already owns it (back on a board after leaving one): its own lock is not another tab
  if (await alive(id)) {
    tabMemo = randomId();
    try {
      sessionStorage.setItem("ppos-tab", tabMemo);
    } catch {
      /* see above */
    }
  }
  holdTab(tabMemo!);
  return tabMemo!;
}
const held = new Set<string>();
/** Mark this page as the live owner of its tab id (a Web Lock lives exactly as long as the page; the heartbeat covers insecure origins). */
export function holdTab(tab: string) {
  if (held.has(tab)) return;
  held.add(tab);
  try {
    void navigator.locks?.request(`ppos-tab:${tab}`, () => new Promise<never>(() => undefined));
  } catch {
    /* no Web Locks */
  }
  const beat = () => {
    try {
      localStorage.setItem(`ppos-tab-live:${tab}`, String(Date.now()));
    } catch {
      /* storage unavailable */
    }
  };
  beat();
  setInterval(beat, 5000);
  window.addEventListener("pagehide", (e) => {
    if (e.persisted) return; // kept for Back/Forward: still alive
    try {
      localStorage.removeItem(`ppos-tab-live:${tab}`);
    } catch {
      /* storage unavailable */
    }
  });
}
/** Is some page (other than a closed or crashed one) still holding this tab id? */
export async function tabAlive(tab: string, now: number = Date.now(), store: Store = localStorage): Promise<boolean> {
  try {
    if (navigator.locks?.request) {
      let free = false;
      await navigator.locks.request(`ppos-tab:${tab}`, { ifAvailable: true }, (lock) => {
        free = !!lock;
      });
      return !free;
    }
  } catch {
    /* fall through to the heartbeat */
  }
  try {
    const at = Number(store.getItem(`ppos-tab-live:${tab}`));
    // a hidden window's timer may run only once a minute: well beyond that before it counts as closed
    return !!at && now - at < 150_000;
  } catch {
    return false;
  }
}

export const outboxKey = (boardId: string, tab: string) => `${OUTBOX}${boardId}:${tab}`;

// The browser writes localStorage to disk lazily (Chromium: a few seconds after the last change), so a killed browser could
// lose the last few seconds of typing. Every outbox is therefore mirrored into IndexedDB, whose transactions are committed
// durably, and put back into localStorage when a board opens and the key is missing.
const IDB_NAME = "ppos-outbox";
const IDB_STORE = "boxes";
let idbOpen: Promise<IDBDatabase | null> | null = null;
let idbChain: Promise<unknown> = Promise.resolve();
const mirrorDb = (): Promise<IDBDatabase | null> =>
  (idbOpen ??= new Promise((resolve) => {
    try {
      if (typeof indexedDB === "undefined") return resolve(null);
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(IDB_STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
      req.onblocked = () => resolve(null);
    } catch {
      resolve(null);
    }
  }));
/** Run one durable transaction; the writes of one tab happen in the order they were asked for. */
function mirrorRun<T>(mode: IDBTransactionMode, work: (st: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const next = idbChain.then(async () => {
    const db = await mirrorDb();
    if (!db) return undefined;
    return new Promise<T | undefined>((resolve) => {
      try {
        const tx = db.transaction(IDB_STORE, mode, { durability: "strict" });
        const req = work(tx.objectStore(IDB_STORE));
        tx.oncomplete = () => resolve(req ? req.result : undefined);
        tx.onerror = tx.onabort = () => resolve(undefined);
      } catch {
        resolve(undefined);
      }
    });
  });
  idbChain = next.catch(() => undefined);
  return next;
}
const mirrorPut = (key: string, raw: string) => void mirrorRun("readwrite", (st) => void st.put(raw, key));
const mirrorDelete = (key: string) => void mirrorRun("readwrite", (st) => void st.delete(key));
/** Wait until the mirror has everything written so far (tests, and leaving the page). */
export const mirrorSettled = () => idbChain.then(() => undefined);
/** Put outboxes of this board that exist only in IndexedDB (the browser died before localStorage reached the disk) back into `store`. */
export async function restoreMirror(boardId: string, store: Store = localStorage): Promise<number> {
  const prefix = `${OUTBOX}${boardId}:`;
  let n = 0;
  try {
    const keys = (await mirrorRun("readonly", (st) => st.getAllKeys())) as IDBValidKey[] | undefined;
    for (const k of keys ?? []) {
      if (typeof k !== "string" || !k.startsWith(prefix) || store.getItem(k) !== null) continue;
      const raw = (await mirrorRun("readonly", (st) => st.get(k))) as string | undefined;
      if (typeof raw === "string") {
        store.setItem(k, raw);
        n++;
      }
    }
  } catch {
    /* no mirror: localStorage alone */
  }
  return n;
}

/** Write this tab's outbox, or remove it when there is nothing unsaved (or it is too big to keep: never leave an older one behind).
 *  False: there is something unsaved, and the browser did not take it. */
export function saveOutbox(boardId: string, box: Outbox | null, store: Store = localStorage, tab: string = tabId()): boolean {
  const key = outboxKey(boardId, tab);
  const mirrored = store === globalThis.localStorage;
  try {
    if (!box || (!box.up.length && !box.del.length)) {
      store.removeItem(key);
      if (mirrored) mirrorDelete(key);
      return true;
    }
    const raw = JSON.stringify(box);
    if (raw.length > OUTBOX_MAX) {
      store.removeItem(key);
      if (mirrored) mirrorDelete(key);
      return false;
    }
    store.setItem(key, raw);
    if (mirrored) mirrorPut(key, raw);
    return true;
  } catch {
    return !box || (!box.up.length && !box.del.length); // storage unavailable or full: the network save is still tried
  }
}

const parseBox = (raw: string | null): Outbox | null => {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as Partial<Outbox>;
    if (v.v !== 2 || !Array.isArray(v.up) || !Array.isArray(v.del)) return null; // an older format has no bases: it cannot be merged safely
    return v as Outbox;
  } catch {
    return null;
  }
};

export interface FoundOutbox {
  key: string;
  /** The tab that wrote it ("" for the one-per-board key of older versions). */
  tab: string;
  box: Outbox | null;
}
/** Every outbox for this board in this browser (all tabs, and the older single-key one). */
export function listOutboxes(boardId: string, store: Store = localStorage): FoundOutbox[] {
  const out: FoundOutbox[] = [];
  try {
    const prefix = `${OUTBOX}${boardId}:`;
    const legacy = `${OUTBOX}${boardId}`;
    const n = store.length ?? 0;
    for (let i = 0; i < n; i++) {
      const key = store.key?.(i);
      if (!key) continue;
      if (key === legacy) out.push({ key, tab: "", box: parseBox(store.getItem(key)) });
      else if (key.startsWith(prefix) && !key.slice(prefix.length).includes(":")) out.push({ key, tab: key.slice(prefix.length), box: parseBox(store.getItem(key)) });
    }
  } catch {
    /* storage unavailable */
  }
  return out;
}

/** The boards that have an outbox in this browser. */
export function outboxBoards(): string[] {
  try {
    const ids = Object.keys(localStorage).filter((k) => k.startsWith(OUTBOX)).map((k) => k.slice(OUTBOX.length).split(":")[0]!);
    return [...new Set(ids)];
  } catch {
    return []; // storage unavailable
  }
}

interface Lease {
  by: string;
  until: number;
}
const leaseKey = (boardId: string, tab: string) => `${LEASE}${boardId}:${tab}`;
const readLease = (store: Store, key: string): Lease | null => {
  try {
    const v = JSON.parse(store.getItem(key) ?? "null") as Lease | null;
    return v && typeof v.by === "string" ? v : null;
  } catch {
    return null;
  }
};
/** Take (or renew) the right to replay an orphaned outbox; false when another live tab holds it. */
export function takeLease(boardId: string, orphan: string, me: string, now: number, store: Store = localStorage): boolean {
  const key = leaseKey(boardId, orphan);
  try {
    const cur = readLease(store, key);
    if (cur && cur.by !== me && cur.until > now) return false;
    store.setItem(key, JSON.stringify({ by: me, until: now + LEASE_MS }));
    return readLease(store, key)?.by === me; // two tabs writing at once: the last write wins, the other sees it here
  } catch {
    return false;
  }
}
export function dropLease(boardId: string, orphan: string, me: string, store: Store = localStorage) {
  const key = leaseKey(boardId, orphan);
  try {
    if (readLease(store, key)?.by === me) store.removeItem(key);
  } catch {
    /* storage unavailable */
  }
}

export interface Claimed extends FoundOutbox {
  box: Outbox;
}
/** The outboxes this tab may replay now: its own, and those of tabs that are gone (not live) and not leased by another tab. */
export async function claimOutboxes(boardId: string, me: string, opts: { store?: Store; now?: number; alive?: (tab: string) => Promise<boolean>; lease?: boolean } = {}): Promise<Claimed[]> {
  const store = opts.store ?? localStorage;
  const now = opts.now ?? Date.now();
  const alive = opts.alive ?? ((t: string) => tabAlive(t, now, store));
  if (store === globalThis.localStorage) await restoreMirror(boardId, store);
  const got: Claimed[] = [];
  for (const f of listOutboxes(boardId, store)) {
    if (!f.box) {
      try {
        store.removeItem(f.key);
        if (store === globalThis.localStorage) mirrorDelete(f.key); // unreadable or from an older format
      } catch {
        /* storage unavailable */
      }
      continue;
    }
    if (f.tab && f.tab !== me) {
      if (await alive(f.tab)) continue; // a live tab still owns it
      if (opts.lease !== false && !takeLease(boardId, f.tab, me, now, store)) continue;
    }
    got.push(f as Claimed);
  }
  return got;
}
/** After the replayed items reached the server (or this tab's own outbox rewrote them): the orphans can go. */
export function releaseOutboxes(boardId: string, me: string, claimed: { key: string; tab: string; box?: Outbox | null }[], store: Store = localStorage) {
  for (const c of claimed) {
    try {
      // written again since it was taken over: that text is nowhere else, so it stays
      const newer = !!c.box && ![null, JSON.stringify(c.box)].includes(store.getItem(c.key));
      if (c.tab !== me && !newer) {
        store.removeItem(c.key);
        if (store === globalThis.localStorage) mirrorDelete(c.key);
      }
    } catch {
      /* storage unavailable */
    }
    if (c.tab && c.tab !== me) dropLease(boardId, c.tab, me, store);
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
  /** Deleted before the page closed, but saved elsewhere since: they stay (as the other tab left them). */
  keptDeletes: BoardItem[];
  /** How many replayed edits actually differ from what the server has. */
  changed: number;
}

/** Put a saved outbox back on top of the server's current items through the same field merge as a live save. Nothing is
 *  overwritten blindly and nothing deleted elsewhere is re-created. */
export function replayOutbox(server: BoardItem[], box: Outbox): Replay {
  const byId = new Map(server.map((i) => [i.id, i]));
  const r: Replay = { items: server, up: new Set(), del: new Set(), conflicts: [], deletedElsewhere: [], keptDeletes: [], changed: 0 };
  const out = new Map(byId);
  for (const { item: mine, base: saved, sent } of box.up) {
    const cur = byId.get(mine.id);
    // a new item the server may already have: what was sent whole is the common ancestor
    const ancestor = cur && sent?.length ? (sent.find((w) => CONTENT_ONLY.every((k) => same(w[k], cur[k]))) ?? sent[sent.length - 1]!) : null;
    const base = saved ?? (ancestor ? { rev: "", item: ancestor } : null);
    if (!base) {
      if (!cur) {
        out.set(mine.id, mine); // a new item the server never got
        r.up.add(mine.id);
        r.changed++;
      }
      continue; // the server has it already (the page's last save landed)
    }
    if (!cur) {
      if (saved) r.deletedElsewhere.push(mine);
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
    if (d.rev && cur.updated_at && d.rev !== cur.updated_at) {
      r.keptDeletes.push(cur); // somebody changed it since: keep their version, and say so
      continue;
    }
    out.delete(d.id);
    r.del.add(d.id);
    r.changed++;
  }
  r.items = [...out.values()];
  return r;
}

/** Replay several outboxes one after the other (each on top of the result of the one before). */
export function replayAll(server: BoardItem[], boxes: Outbox[]): Replay {
  let acc: Replay = { items: server, up: new Set(), del: new Set(), conflicts: [], deletedElsewhere: [], keptDeletes: [], changed: 0 };
  for (const box of boxes) {
    const r = replayOutbox(acc.items, box);
    acc = {
      items: r.items,
      up: new Set([...acc.up, ...r.up]),
      del: new Set([...acc.del, ...r.del]),
      conflicts: [...acc.conflicts, ...r.conflicts],
      deletedElsewhere: [...acc.deletedElsewhere, ...r.deletedElsewhere],
      keptDeletes: [...acc.keptDeletes, ...r.keptDeletes],
      changed: acc.changed + r.changed,
    };
  }
  return acc;
}
