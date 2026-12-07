/** Undo and redo for a board (no React): each step stores only the items this editor changed, as before/after copies.
 *  Applying a step works field by field and skips fields somebody else changed since, so undo never reverts other
 *  tabs' work and never deletes items another tab created. */
import { FIELDS, mergeTableText, type Guard } from "./boardSync";
import type { BoardItem } from "./board";

/** `null` = the item did not exist (before: it was created by the step; after: it was deleted by it). */
export interface Step {
  before: Record<string, BoardItem | null>;
  after: Record<string, BoardItem | null>;
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
const MAX_STEPS = 100;

export class History {
  undo: Step[] = [];
  redo: Step[] = [];
  clear() {
    this.undo = [];
    this.redo = [];
  }
  /** A new edit: it can be undone, and what was undone before it cannot be redone any more. */
  record(step: Step | null) {
    if (!step) return;
    this.undo.push(step);
    if (this.undo.length > MAX_STEPS) this.undo.shift();
    this.redo = [];
  }
}

/** What changed from `prev` to `next` (compared item by item; same object = unchanged), or null. */
export function diffStep(prev: BoardItem[], next: BoardItem[]): Step | null {
  const before: Record<string, BoardItem | null> = {};
  const after: Record<string, BoardItem | null> = {};
  const prevById = new Map(prev.map((i) => [i.id, i]));
  const nextIds = new Set<string>();
  for (const i of next) {
    nextIds.add(i.id);
    const p = prevById.get(i.id);
    if (p === i) continue;
    if (p && FIELDS.every((k) => same(p[k], i[k]))) continue;
    before[i.id] = p ?? null;
    after[i.id] = i;
  }
  for (const p of prev)
    if (!nextIds.has(p.id)) {
      before[p.id] = p;
      after[p.id] = null;
    }
  return Object.keys(after).length ? { before, after } : null;
}

/** A drag or resize step: only the position and size of the items this editor moved (`ids`), from where they were when the gesture
 *  began. Other tabs' changes that arrive during the gesture (merged saves, kept or restored items) are never part of it. */
export function geometryStep(start: BoardItem[], now: BoardItem[], ids: ReadonlySet<string>): Step | null {
  const was = new Map(start.map((i) => [i.id, i]));
  const prev: BoardItem[] = [];
  const next: BoardItem[] = [];
  for (const i of now) {
    const s = was.get(i.id);
    if (!ids.has(i.id) || !s) continue;
    prev.push({ ...i, x: s.x, y: s.y, w: s.w, h: s.h });
    next.push(i);
  }
  return diffStep(prev, next);
}

const strip = ({ updated_at: _rev, ...rest }: BoardItem): BoardItem => rest;

/** Style keys this step changed are set back only where nobody changed them since (votes: the change is added as a difference). */
function rebaseStyle(from: Record<string, unknown>, to: Record<string, unknown>, cur: Record<string, unknown>): Record<string, unknown> {
  const out = { ...cur };
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (same(from[key], to[key])) continue;
    if (key === "votes" && [from[key] ?? 0, to[key] ?? 0, cur[key] ?? 0].every((v) => typeof v === "number")) {
      const n = Math.max(0, Math.trunc((cur[key] as number | undefined ?? 0) + ((to[key] as number | undefined) ?? 0) - ((from[key] as number | undefined) ?? 0)));
      if (n) out[key] = n;
      else delete out[key];
    } else if (same(cur[key], from[key])) {
      if (to[key] === undefined || to[key] === null) delete out[key];
      else out[key] = to[key];
    }
  }
  return out;
}

export interface Applied {
  items: BoardItem[];
  /** Whether anything changed at all. */
  changed: boolean;
  /** Items the step wanted to change but somebody else had changed or removed since. */
  skipped: number;
  /** For each item the step changed: what it expects to find on the server (this screen may be older than the server). */
  guards: Map<string, Guard>;
}

/** The style keys a step changed, with the values on each side (votes are a difference, not a value to check). */
function styleKeys(from: Record<string, unknown>, to: Record<string, unknown>) {
  const expect: Record<string, unknown> = {};
  const set: Record<string, unknown> = {};
  for (const key of new Set([...Object.keys(from), ...Object.keys(to)])) {
    if (key === "votes" || same(from[key], to[key])) continue;
    expect[key] = from[key];
    set[key] = to[key];
  }
  return { expect, to: set };
}

/** Undo (`dir` "undo": back to `before`) or redo a step on top of the current items. */
export function applyStep(current: BoardItem[], step: Step, dir: "undo" | "redo"): Applied {
  const from = dir === "undo" ? step.after : step.before;
  const to = dir === "undo" ? step.before : step.after;
  const byId = new Map(current.map((i) => [i.id, i]));
  let changed = false;
  let skipped = 0;
  const guards = new Map<string, Guard>();
  for (const id of Object.keys(to)) {
    const f = from[id] ?? null;
    const t = to[id] ?? null;
    const cur = byId.get(id);
    if (!f && t) {
      // back from deleted
      if (cur) skipped++;
      else {
        byId.set(id, strip(t));
        changed = true;
      }
    } else if (f && !t) {
      // back to not existing: only an item still as this step left it (nobody has typed into it since)
      if (cur && (["kind", "text", "from_id", "to_id", "ref_id"] as const).every((k) => same(cur[k], f[k]))) {
        byId.delete(id);
        changed = true;
      } else skipped++;
    } else if (f && t) {
      if (!cur) {
        skipped++; // deleted elsewhere
        continue;
      }
      const next: BoardItem = { ...cur };
      let hit = false;
      let miss = false;
      const guard: Guard = {};
      for (const k of FIELDS) {
        if (same(f[k], t[k])) continue;
        if (k === "style") {
          const style = rebaseStyle((f.style ?? {}) as Record<string, unknown>, (t.style ?? {}) as Record<string, unknown>, (cur.style ?? {}) as Record<string, unknown>);
          if (!same(style, cur.style)) {
            next.style = style as BoardItem["style"];
            hit = true;
          }
          const keys = styleKeys((f.style ?? {}) as Record<string, unknown>, (t.style ?? {}) as Record<string, unknown>);
          if (Object.keys(keys.expect).length) guard.style = { expect: keys.expect, to: keys.to };
        } else if (same(cur[k], f[k])) {
          (next as unknown as Record<string, unknown>)[k] = t[k];
          hit = true;
          if (!(k === "text" && cur.kind === "table")) guard[k] = { expect: f[k], to: t[k] }; // a table's cells are merged cell by cell
        } else if (k === "text" && cur.kind === "table" && typeof f.text === "string" && typeof t.text === "string" && typeof cur.text === "string") {
          // another cell of this table changed since: only the cells this step changed are set back
          const merged = mergeTableText(f.text, cur.text, t.text);
          if (merged !== null && merged !== cur.text) {
            next.text = merged;
            hit = true;
          } else if (merged === null) miss = true;
        } else miss = true; // changed elsewhere since: that value stays
      }
      if (hit && Object.keys(guard).length) guards.set(id, guard);
      if (miss) skipped++;
      if (hit) {
        byId.set(id, next);
        changed = true;
      }
    }
  }
  const order = new Map(current.map((i, n) => [i.id, n]));
  const kept = current.filter((i) => byId.has(i.id)).map((i) => byId.get(i.id)!);
  const added = [...byId.values()].filter((i) => !order.has(i.id));
  const items = [...kept, ...added];
  return { items, changed, skipped, guards };
}
