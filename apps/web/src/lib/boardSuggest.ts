/** Smart drawing: what could be lined up, spaced evenly or made the same size (no React). Nothing here changes a board;
 *  it says what a change would be. Pinned items never move, a group moves as a whole, frames and pen strokes are left
 *  alone, text is never touched, and items are only compared within the same frame. */
import { type BoardItem, type Box, inside, isBox, isPinned } from "./board";
import { isLoose } from "./boardArrows";
import { canFit, fitArrows } from "./boardFit";
import { groupOf } from "./boardGroups";

/** This near is "nearly" in line, the same gap or the same size. */
export const NEAR = 24;
/** Farther apart than this, two items are not neighbours. */
const REACH = 360;
const EVEN = 0.5;

/** New places and sizes by item id. */
export type Changes = Map<string, { x?: number; y?: number; w?: number; h?: number }>;
export interface Suggestion {
  kind: "align" | "gaps" | "size";
  text: string;
  /** The items it is about. */
  ids: string[];
  changes: Changes;
  /** The same suggestion for the same items in the same places has the same key. */
  key: string;
}

type Axis = "x" | "y";
const len = (a: Axis) => (a === "x" ? "w" : "h");
const other = (a: Axis): Axis => (a === "x" ? "y" : "x");
const mid = (b: Box, a: Axis) => b[a] + b[len(a)] / 2;
const end = (b: Box, a: Axis) => b[a] + b[len(a)];
const r1 = (v: number) => Math.round(v * 10) / 10;
const overlap = (a: Box, b: Box) => a.x < b.x + b.w - EVEN && a.x + a.w > b.x + EVEN && a.y < b.y + b.h - EVEN && a.y + a.h > b.y + EVEN;
/** The free room between two boxes (0 when they overlap). */
const apart = (a: Box, b: Box) => Math.max(0, b.x - end(a, "x"), a.x - end(b, "x"), b.y - end(a, "y"), a.y - end(b, "y"));

/** What moves as one: an item, or a group. */
interface Unit extends Box {
  items: BoardItem[];
  still: boolean;
  frame: string;
}
const takesPart = (i: BoardItem) => isBox(i) && i.kind !== "frame" && i.kind !== "drawing";
function unitsOf(items: BoardItem[]): Unit[] {
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.w * a.h - b.w * b.h);
  const sets = new Map<string, BoardItem[]>();
  for (const i of items) {
    if (i.kind === "frame" || !(isBox(i) || (groupOf(i) && isLoose(i)))) continue;
    const key = groupOf(i) ?? i.id;
    const list = sets.get(key);
    if (list) list.push(i);
    else sets.set(key, [i]);
  }
  const out: Unit[] = [];
  for (const list of sets.values()) {
    if (!list.some(takesPart)) continue;
    const boxes = list.filter(isBox); // a loose arrow of a group goes along, but is no part of its size
    const x = Math.min(...boxes.map((i) => i.x));
    const y = Math.min(...boxes.map((i) => i.y));
    const w = Math.max(...boxes.map((i) => i.x + i.w)) - x;
    const h = Math.max(...boxes.map((i) => i.y + i.h)) - y;
    const at = { ...list[0]!, x, y, w, h };
    out.push({ x, y, w, h, items: list, still: list.some(isPinned), frame: frames.find((f) => inside(f, at))?.id ?? "" });
  }
  return out;
}

/** Would these new boxes cover something they did not cover before? */
function covers(next: Map<Unit, Box>, all: Unit[]): boolean {
  for (const [u, box] of next)
    for (const o of all) {
      if (o === u) continue;
      const there = next.get(o) ?? o;
      if (overlap(box, there) && !overlap(u, o)) return true;
    }
  return false;
}
/** Would these new boxes undo an alignment that is there? Then one suggestion could take back another, without end. */
function breaks(next: Map<Unit, Box>, all: Unit[]): boolean {
  for (const [u, box] of next)
    for (const o of all) {
      if (o === u || o.frame !== u.frame || apart(u, o) > REACH) continue;
      const there = next.get(o) ?? o;
      if ((inLine(u, o, "x") && !inLine(box, there, "x")) || (inLine(u, o, "y") && !inLine(box, there, "y"))) return true;
    }
  return false;
}
/** The changes that put these units in their new boxes; only what really moves. */
function changesFor(next: Map<Unit, Box>): Changes {
  const out: Changes = new Map();
  for (const [u, box] of next) {
    if (u.still) continue;
    const resized = Math.abs(box.w - u.w) > EVEN || Math.abs(box.h - u.h) > EVEN;
    if (!resized && Math.abs(box.x - u.x) <= EVEN && Math.abs(box.y - u.y) <= EVEN) continue;
    for (const i of u.items) out.set(i.id, resized ? { x: r1(box.x), y: r1(box.y), w: r1(box.w), h: r1(box.h) } : { x: r1(i.x + box.x - u.x), y: r1(i.y + box.y - u.y) });
  }
  return out;
}
export const applyChanges = (items: BoardItem[], changes: Changes): BoardItem[] => items.map((i) => (changes.has(i.id) ? { ...i, ...changes.get(i.id)! } : i));

/** The value most of them have; else the middle one. */
function typical(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  let best = sorted[Math.floor((sorted.length - 1) / 2)]!;
  let most = 1;
  for (let n = 0, m = 0; n < sorted.length; n = m) {
    while (m < sorted.length && sorted[m]! - sorted[n]! <= EVEN) m++;
    if (m - n > most) [most, best] = [m - n, sorted[n]!];
  }
  return best;
}

/** The units that are nearly in line with this one along an axis (they share a row for "y", a column for "x"), found
 *  from neighbour to neighbour. */
function lineOf(start: Unit, all: Unit[], a: Axis, near: number): Unit[] {
  const lane = all.filter((u) => u !== start && u.frame === start.frame && Math.abs(mid(u, a) - mid(start, a)) <= near);
  const found = [start];
  for (let n = 0; n < found.length; n++)
    for (let m = lane.length - 1; m >= 0; m--)
      if (apart(found[n]!, lane[m]!) <= REACH) found.push(...lane.splice(m, 1));
  return found;
}

/** Where to line them up: by the edge or middle they differ in least; `moved` follow the others. */
function lineUp(line: Unit[], a: Axis, moved: ReadonlySet<Unit>): Map<Unit, Box> {
  const marks = [(u: Box) => mid(u, a), (u: Box) => u[a], (u: Box) => end(u, a)];
  const spread = (f: (u: Box) => number) => Math.max(...line.map(f)) - Math.min(...line.map(f));
  const mark = marks.reduce((best, f) => (spread(f) < spread(best) - EVEN ? f : best));
  const pinned = line.filter((u) => u.still);
  const settled = line.filter((u) => !moved.has(u));
  const to = typical((pinned.length ? pinned : settled.length ? settled : line).map(mark));
  return new Map(line.map((u) => [u, { x: u.x, y: u.y, w: u.w, h: u.h, [a]: u.still ? u[a] : u[a] + to - mark(u) }]));
}
/** In line already: they share a middle or an edge. */
const inLine = (u: Box, v: Box, a: Axis) => Math.abs(mid(u, a) - mid(v, a)) <= EVEN || Math.abs(u[a] - v[a]) <= EVEN || Math.abs(end(u, a) - end(v, a)) <= EVEN;

const keyOf = (kind: string, units: Unit[]) => `${kind}|${units.flatMap((u) => u.items).map((i) => `${i.id}:${Math.round(i.x)},${Math.round(i.y)},${Math.round(i.w)},${Math.round(i.h)}`).sort().join(";")}`;
const made = (kind: Suggestion["kind"], text: string, line: Unit[], next: Map<Unit, Box>, all: Unit[]): Suggestion | null => {
  const changes = changesFor(next);
  if (!changes.size || covers(next, all) || breaks(next, all)) return null;
  return { kind, text, changes, ids: line.flatMap((u) => u.items.map((i) => i.id)), key: keyOf(kind, line) };
};

function alignment(u: Unit, all: Unit[], moved: ReadonlySet<Unit>): Suggestion[] {
  const out: Suggestion[] = [];
  for (const a of ["y", "x"] as const) {
    const line = lineOf(u, all, a, NEAR);
    // nothing to say when each of them shares an edge or middle with another one of the line already
    if (line.length < 2 || line.every((v) => line.some((w) => w !== v && inLine(v, w, a)))) continue;
    const s = made("align", `Line up these ${line.length}`, line, lineUp(line, a, moved), all);
    if (s) out.push(s);
  }
  return out;
}

/** The unbroken run of a line, in order, around this unit: each next one a little further on, not too far. */
function runOf(u: Unit, line: Unit[], a: Axis): Unit[] {
  const sorted = [...line].sort((x, y) => x[a] - y[a]);
  const at = sorted.indexOf(u);
  const follows = (n: number) => {
    const gap = sorted[n + 1]![a] - end(sorted[n]!, a);
    return gap > 0 && gap <= REACH;
  };
  let from = at;
  let to = at;
  while (from > 0 && follows(from - 1)) from--;
  while (to < sorted.length - 1 && follows(to)) to++;
  return sorted.slice(from, to + 1);
}
const gapsOf = (run: Unit[], a: Axis) => run.slice(1).map((v, n) => v[a] - end(run[n]!, a));

function spacing(u: Unit, all: Unit[]): Suggestion[] {
  const out: Suggestion[] = [];
  for (const a of ["x", "y"] as const) {
    let run = runOf(u, lineOf(u, all, other(a), NEAR), a);
    // the longest part of the run around it whose gaps are nearly equal
    const near = (part: Unit[]) => Math.max(...gapsOf(part, a)) - Math.min(...gapsOf(part, a)) <= NEAR;
    let best: Unit[] = [];
    const at = run.indexOf(u);
    for (let from = 0; from <= at; from++) for (let to = run.length; to >= Math.max(at + 1, from + 3); to--) if (to - from > best.length && near(run.slice(from, to))) best = run.slice(from, to);
    run = best;
    if (run.length < 3) continue;
    const gaps = gapsOf(run, a);
    if (Math.max(...gaps) - Math.min(...gaps) <= 1) continue;
    const gap = typical(gaps);
    // from a pinned one, else from the first
    const k = Math.max(0, run.findIndex((v) => v.still));
    const starts: number[] = [];
    starts[k] = run[k]![a];
    for (let n = k + 1; n < run.length; n++) starts[n] = starts[n - 1]! + run[n - 1]![len(a)] + gap;
    for (let n = k - 1; n >= 0; n--) starts[n] = starts[n + 1]! - gap - run[n]![len(a)];
    if (run.some((v, n) => v.still && Math.abs(starts[n]! - v[a]) > EVEN)) continue;
    const s = made("gaps", `Space these ${run.length} evenly`, run, new Map(run.map((v, n) => [v, { x: v.x, y: v.y, w: v.w, h: v.h, [a]: starts[n]! }])), all);
    if (s) out.push(s);
  }
  return out;
}

/** Only boxes with words in them are made the same size: a picture, a table or a card has a size of its own. */
const sizable = (u: Unit) => u.items.length === 1 && (u.items[0]!.kind === "sticky" || u.items[0]!.kind === "shape");
const look = (u: Unit) => `${u.items[0]!.kind}|${u.items[0]!.style.shape ?? "rect"}`;
const alike = (u: Unit, v: Unit) => sizable(v) && look(u) === look(v) && u.frame === v.frame && Math.abs(u.w - v.w) <= NEAR && Math.abs(u.h - v.h) <= NEAR;
const resized = (u: Unit, w: number, h: number): Box => (u.still ? u : { x: u.x + (u.w - w) / 2, y: u.y + (u.h - h) / 2, w, h });

function sizing(u: Unit, all: Unit[], moved: ReadonlySet<Unit>): Suggestion[] {
  if (!sizable(u)) return [];
  const set = [u, ...all.filter((v) => v !== u && alike(u, v) && apart(u, v) <= REACH)];
  if (set.length < 2) return [];
  const pinned = set.filter((v) => v.still);
  const settled = set.filter((v) => !moved.has(v));
  const from = pinned.length ? pinned : settled.length ? settled : set;
  const [w, h] = [typical(from.map((v) => v.w)), typical(from.map((v) => v.h))];
  const s = made("size", `Make these ${set.length} the same size`, set, new Map(set.map((v) => [v, resized(v, w, h)])), all);
  return s ? [s] : [];
}

/** The one thing worth proposing for what was just moved, added or resized: lining up before equal gaps before equal
 *  sizes. `declined`: keys that were turned down. */
export function suggest(items: BoardItem[], touched: ReadonlySet<string>, declined: ReadonlySet<string> = new Set()): Suggestion | null {
  const all = unitsOf(items);
  const moved = new Set(all.filter((u) => u.items.some((i) => touched.has(i.id))));
  if (!moved.size || moved.size > 40) return null; // a whole board that was pasted or moved asks for nothing
  for (const kind of [(u: Unit) => alignment(u, all, moved), (u: Unit) => spacing(u, all), (u: Unit) => sizing(u, all, moved)])
    for (const u of moved) {
      const found = kind(u).find((s) => !declined.has(s.key));
      if (found) return found;
    }
  return null;
}

// ---- tidy drawing: all of it at once, for what is selected

/** Lines of units whose middles are nearly the same along `a`. */
function linesOf(units: Unit[], a: Axis): Unit[][] {
  const out: Unit[][] = [];
  let line: Unit[] = [];
  for (const u of [...units].sort((x, y) => mid(x, a) - mid(y, a))) {
    if (line.length && (mid(u, a) - mid(line[0]!, a) > NEAR || u.frame !== line[0]!.frame)) {
      out.push(line);
      line = [];
    }
    line.push(u);
  }
  if (line.length) out.push(line);
  return out;
}

function tidyOnce(items: BoardItem[], chosen: ReadonlySet<string>): Changes {
  const out: Changes = new Map();
  let now = items;
  const pick = () => {
    const all = unitsOf(now);
    return { all, mine: all.filter((u) => u.items.some((i) => chosen.has(i.id))) };
  };
  const take = (next: Map<Unit, Box>, all: Unit[]) => {
    if (covers(next, all)) return;
    const changes = changesFor(next);
    if (!changes.size) return;
    for (const [id, c] of changes) out.set(id, { ...out.get(id), ...c });
    now = applyChanges(now, changes);
  };
  // sizes
  {
    const { all, mine } = pick();
    const left = mine.filter(sizable);
    while (left.length) {
      const first = left.shift()!;
      const set = [first, ...left.filter((v) => alike(first, v))];
      for (const v of set.slice(1)) left.splice(left.indexOf(v), 1);
      if (set.length < 2) continue;
      const from = set.some((v) => v.still) ? set.filter((v) => v.still) : set;
      const [w, h] = [typical(from.map((v) => v.w)), typical(from.map((v) => v.h))];
      take(new Map(set.map((v) => [v, resized(v, w, h)])), all);
    }
  }
  // rows and columns
  for (const a of ["y", "x"] as const)
    for (let n = 0; ; n++) {
      const { all, mine } = pick();
      const lines = linesOf(mine, a).filter((l) => l.length > 1);
      if (n >= lines.length) break;
      take(lineUp(lines[n]!, a, new Set()), all);
    }
  // equal gaps; what stands in one column (or row) with a moved one moves with it, so nothing gets out of line
  for (const a of ["x", "y"] as const) {
    const done = new Set<string>();
    for (let n = 0; ; n++) {
      const { all, mine } = pick();
      const lines = linesOf(mine, other(a)).filter((l) => l.length > 2).sort((x, y) => y.length - x.length);
      if (n >= lines.length) break;
      const run = [...lines[n]!].sort((x, y) => x[a] - y[a]);
      const gaps = gapsOf(run, a);
      if (Math.min(...gaps) <= 0 || Math.max(...gaps) - Math.min(...gaps) > NEAR * 2) continue;
      const gap = typical(gaps);
      const next = new Map<Unit, Box>();
      let at = run[0]![a];
      let held = false;
      for (const u of run) {
        const d = at - u[a];
        const mates = mine.filter((v) => Math.abs(mid(v, a) - mid(u, a)) <= EVEN);
        if (Math.abs(d) > EVEN) {
          if (mates.some((v) => v.still || done.has(v.items[0]!.id))) held = true;
          for (const v of mates) next.set(v, { x: v.x, y: v.y, w: v.w, h: v.h, [a]: v[a] + d });
        }
        at += u[len(a)] + gap;
      }
      for (const u of run) for (const v of mine) if (Math.abs(mid(v, a) - mid(u, a)) <= EVEN) done.add(v.items[0]!.id);
      if (!held) take(next, all);
    }
  }
  return out;
}

/** Sizes, rows, columns and gaps of what is selected, and its arrows fitted. Null when there is nothing to do. */
export function tidyDrawing(items: BoardItem[], chosen: ReadonlySet<string>): BoardItem[] | null {
  let now = items;
  // until nothing changes any more, so that doing it again does nothing
  for (let n = 0; n < 8; n++) {
    const changes = tidyOnce(now, chosen);
    if (!changes.size) break;
    now = applyChanges(now, changes);
  }
  const fitted = fitArrows(now, chosen);
  if (fitted) now = fitted;
  return now === items || now.every((i, n) => i === items[n] || same(i, items[n]!)) ? null : now.map((i, n) => (same(i, items[n]!) ? items[n]! : i));
}
const same = (a: BoardItem, b: BoardItem) => a === b || (Math.abs(a.x - b.x) <= EVEN && Math.abs(a.y - b.y) <= EVEN && Math.abs(a.w - b.w) <= EVEN && Math.abs(a.h - b.h) <= EVEN && a.style === b.style);

/** Is there anything here a tidy could be about (two boxes, or an arrow that could be fitted)? Cheap: for showing the button. */
export function canTidy(items: BoardItem[], chosen: ReadonlySet<string>): boolean {
  let boxes = 0;
  for (const i of items) if (chosen.has(i.id) && takesPart(i) && ++boxes > 1) return true;
  const byId = new Map(items.map((i) => [i.id, i]));
  return items.some((i) => chosen.has(i.id) && canFit(i, byId));
}
