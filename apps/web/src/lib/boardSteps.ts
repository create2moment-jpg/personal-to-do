/** Step by step: the items of a frame (a slide) that are shown one after another while presenting (no React).
 *  An item's step is a whole number in `style.step`; an item without one is always there. Only the order of the numbers
 *  counts, so gaps (a copied or deleted item) do not matter. An arrow has no step of its own: it comes with the later of
 *  the items at its ends. A group comes as one, at the earliest step one of its items has
 *  (a placed drawing is not such a group: showing it box by box is what steps are for). */
import { nextShown } from "./slideOrder";
import { type Box, type BoardItem, bounds, center, inside, isBox, isPinned } from "./board";
import { isLoose, loosePoint } from "./boardArrows";
import { groupOf } from "./boardGroups";

const MAX_STEP = 100_000;

/** The stored step, or null for "always there" (also for a value this version cannot read). */
export function stepOf(i: BoardItem): number | null {
  const s = i.style?.step;
  return typeof s === "number" && Number.isInteger(s) && s >= 1 && s <= MAX_STEP ? s : null;
}

/** What one click brings: an item, or a group. */
export interface Unit {
  key: string;
  ids: string[];
  box: Box;
  step: number | null;
}

/** Where an item is, for deciding which frame holds it; an arrow without items counts by the middle of its two places. */
function spot(i: BoardItem): BoardItem | null {
  if (i.kind !== "connector") return i;
  const a = loosePoint(i, "from");
  const b = loosePoint(i, "to");
  return a && b ? { ...i, x: (a.x + b.x) / 2, y: (a.y + b.y) / 2, w: 0, h: 0 } : null;
}

/** Arrows on an item follow it; only an arrow on no item at all (or one that is in a group) has a step of its own. */
const ownStep = (i: BoardItem) =>
  isBox(i) ? i.kind !== "frame" : i.kind === "connector" && isLoose(i) && ((!i.from_id && !i.to_id) || !!groupOf(i));

/** Which frame each item is on: the smallest one that holds its middle. */
export function framesOfItems(items: BoardItem[]): Map<string, string> {
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.w * a.h - b.w * b.h);
  const out = new Map<string, string>();
  if (!frames.length) return out;
  for (const i of items) {
    if (i.kind === "frame" || i.kind === "comment") continue;
    const at = spot(i);
    const f = at && frames.find((fr) => inside(fr, at));
    if (f) out.set(i.id, f.id);
  }
  return out;
}

/** The groups that are a placed drawing and nothing else: they move as one, but their boxes are shown one by one. */
function drawingGroups(items: BoardItem[]): Set<string> {
  const draws = new Map<string, Set<unknown>>();
  for (const i of items) {
    const g = groupOf(i);
    if (g) (draws.get(g) ?? draws.set(g, new Set()).get(g)!).add(i.style.draw);
  }
  return new Set([...draws].filter(([, d]) => d.size === 1 && typeof [...d][0] === "string").map(([g]) => g));
}

/** The units of a frame, in reading order (rows from the top, each from the left). */
export function unitsOf(items: BoardItem[], frameId: string, on = framesOfItems(items)): Unit[] {
  const byKey = new Map<string, BoardItem[]>();
  const drawings = drawingGroups(items);
  for (const i of items) {
    if (on.get(i.id) !== frameId || !ownStep(i)) continue;
    const g = groupOf(i);
    const key = g && !drawings.has(g) ? g : i.id;
    const members = byKey.get(key);
    if (members) members.push(i);
    else byKey.set(key, [i]);
  }
  const units = [...byKey].map(([key, members]): Unit => {
    const steps = members.flatMap((i) => stepOf(i) ?? []);
    const box = bounds(members.map((i) => spot(i) ?? i).map((i) => (i.kind === "connector" ? { ...i, kind: "sticky" as const } : i)))!;
    return { key, ids: members.map((i) => i.id), box, step: steps.length ? Math.min(...steps) : null };
  });
  return readingOrder(units);
}

function readingOrder(units: Unit[]): Unit[] {
  const sorted = [...units].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x);
  const rows: Unit[][] = [];
  for (const u of sorted) {
    const row = rows[rows.length - 1];
    // the same row while it starts above the middle of the row's first item
    if (row && u.box.y < center(row[0]!.box as BoardItem).y) row.push(u);
    else rows.push([u]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.box.x - b.box.x));
}

/** The units that have a step, as the clicks bring them: one list for every click. */
export function sequence(units: Unit[]): Unit[][] {
  const steps = [...new Set(units.flatMap((u) => u.step ?? []))].sort((a, b) => a - b);
  return steps.map((s) => units.filter((u) => u.step === s));
}

/** Write an order into the items: 1, 2, 3 …; units that are not in it are always there. Null when nothing changes. */
function write(items: BoardItem[], units: Unit[], seq: Unit[][]): BoardItem[] | null {
  const want = new Map<string, number | undefined>(units.flatMap((u) => u.ids.map((id) => [id, undefined] as const)));
  seq.filter((s) => s.length).forEach((s, n) => s.forEach((u) => u.ids.forEach((id) => want.set(id, n + 1))));
  let changed = false;
  const next = items.map((i) => {
    if (!want.has(i.id)) return i;
    const step = want.get(i.id);
    if (i.style?.step === step) return i;
    changed = true;
    const { step: _old, ...style } = i.style;
    return { ...i, style: step === undefined ? style : { ...style, step } };
  });
  return changed ? next : null;
}

/** "Show one by one": an order to start from. Reading order; where arrows join items, along the arrows. Pinned items
 *  (a title, a background) are left always there. */
export function propose(items: BoardItem[], frameId: string): BoardItem[] | null {
  const units = unitsOf(items, frameId);
  const byId = new Map(items.map((i) => [i.id, i]));
  const free = units.filter((u) => !u.ids.some((id) => isPinned(byId.get(id)!)));
  const unitOfItem = new Map(free.flatMap((u) => u.ids.map((id) => [id, u] as const)));
  const next = new Map(free.map((u) => [u, new Set<Unit>()]));
  const waiting = new Map(free.map((u) => [u, 0]));
  for (const c of items) {
    if (c.kind !== "connector") continue;
    const back = c.style.start === "arrow" && c.style.end === "none"; // drawn pointing at where it began
    const from = unitOfItem.get((back ? c.to_id : c.from_id) ?? "");
    const to = unitOfItem.get((back ? c.from_id : c.to_id) ?? "");
    if (!from || !to || from === to || next.get(from)!.has(to)) continue;
    next.get(from)!.add(to);
    waiting.set(to, waiting.get(to)! + 1);
  }
  const done: Unit[] = [];
  const left = new Set(free);
  while (left.size) {
    // what nothing still to come points at; with a circle of arrows, anything
    let ready = free.filter((u) => left.has(u) && !waiting.get(u));
    if (!ready.length) ready = free.filter((u) => left.has(u));
    // go on where the arrows of what was shown last lead; else the next in reading order
    let pick: Unit | undefined;
    for (let n = done.length - 1; n >= 0 && !pick; n--) pick = ready.find((u) => next.get(done[n]!)!.has(u));
    pick ??= ready[0]!;
    done.push(pick);
    left.delete(pick);
    for (const to of next.get(pick)!) waiting.set(to, Math.max(0, waiting.get(to)! - 1));
  }
  return write(items, units, done.map((u) => [u]));
}

/** The frame's units with the one that holds `id`, and where that one is in the order (-1: always there). */
function find(items: BoardItem[], frameId: string, id: string | null) {
  const units = unitsOf(items, frameId);
  const unit = units.find((u) => !!id && u.ids.includes(id));
  const seq = sequence(units);
  return { units, unit, seq, at: unit ? seq.findIndex((s) => s.includes(unit)) : -1 };
}
const without = (seq: Unit[][], unit: Unit) => seq.map((s) => s.filter((u) => u !== unit));

/** A click while the order is being set: this item comes right after the one of `after` (null: first). */
export function giveNext(items: BoardItem[], frameId: string, id: string, after: string | null): BoardItem[] | null {
  const { units, unit, seq } = find(items, frameId, id);
  if (!unit || (after && unit.ids.includes(after))) return null;
  const rest = without(seq, unit).filter((s) => s.length);
  const prev = rest.findIndex((s) => s.some((u) => !!after && u.ids.includes(after)));
  rest.splice(prev + 1, 0, [unit]);
  return write(items, units, rest);
}

/** "Together with the one before", and back: on its own again, right after. */
export function toggleTogether(items: BoardItem[], frameId: string, id: string): BoardItem[] | null {
  const { units, unit, seq, at } = find(items, frameId, id);
  if (!unit || at < 0) return null;
  const next = without(seq, unit);
  if (seq[at]!.length > 1) next.splice(at + 1, 0, [unit]);
  else if (at > 0) next[at - 1]!.push(unit);
  else return null;
  return write(items, units, next);
}

/** "Always there", and back: as the last step. */
export function toggleAlways(items: BoardItem[], frameId: string, id: string): BoardItem[] | null {
  const { units, unit, seq, at } = find(items, frameId, id);
  if (!unit) return null;
  return write(items, units, at < 0 ? [...seq, [unit]] : without(seq, unit));
}

/** One step earlier or later, on its own. */
export function moveStep(items: BoardItem[], frameId: string, id: string, by: -1 | 1): BoardItem[] | null {
  const { units, unit, seq, at } = find(items, frameId, id);
  if (!unit || at < 0) return null;
  const alone = seq[at]!.length === 1;
  const next = without(seq, unit);
  // out of a shared step: just before or after those it was with; else past the neighbouring step
  const to = alone ? at + by : by < 0 ? at : at + 1;
  if (alone) next.splice(at, 1);
  if (to < 0 || to > next.length) return null;
  next.splice(to, 0, [unit]);
  return write(items, units, next);
}

/** Show everything at once again. */
export function clearSteps(items: BoardItem[], frameId: string): BoardItem[] | null {
  const on = framesOfItems(items);
  let changed = false;
  const next = items.map((i) => {
    if (on.get(i.id) !== frameId || i.style?.step === undefined) return i;
    changed = true;
    const { step: _old, ...style } = i.style;
    return { ...i, style };
  });
  return changed ? next : null;
}

/** A slide's plan: how many clicks it takes, and at which one each item comes (items not in the map are always there). */
export function slidePlan(items: BoardItem[], frameId: string | null, on = framesOfItems(items)): { count: number; at: Map<string, number> } {
  const at = new Map<string, number>();
  if (!frameId) return { count: 0, at };
  const seq = sequence(unitsOf(items, frameId, on));
  seq.forEach((s, n) => s.forEach((u) => u.ids.forEach((id) => at.set(id, n + 1))));
  // an arrow never comes before the items it joins (an item of another slide does not hold it back)
  for (const c of items) {
    if (c.kind !== "connector") continue;
    const n = Math.max(at.get(c.id) ?? 0, at.get(c.from_id ?? "") ?? 0, at.get(c.to_id ?? "") ?? 0);
    if (n) at.set(c.id, n);
  }
  return { count: seq.length, at };
}

/** What has not come yet when slide `slide` shows `step` of its steps (slides before it are complete, slides after it
 *  not begun), and what the last click has just brought. */
export function notYet(items: BoardItem[], frames: (string | null)[], slide: number, step: number): { hidden: Set<string>; fresh: Set<string> } {
  const on = framesOfItems(items);
  const hidden = new Set<string>();
  const fresh = new Set<string>();
  // the slide on screen comes last: an arrow between two slides follows what this one says
  const order = frames.map((_, n) => n).sort((a, b) => Number(a === slide) - Number(b === slide));
  for (const n of order) {
    if (n < slide) continue;
    for (const [id, at] of slidePlan(items, frames[n]!, on).at) {
      if (n > slide || at > step) hidden.add(id);
      else if (at === step) fresh.add(id);
    }
  }
  return { hidden, fresh };
}

export interface ShowAt {
  slide: number;
  /** How many of the slide's steps are shown. */
  step: number;
}
export type ShowMove = "next" | "back" | "nextSlide" | "prevSlide" | "home" | "end";

/** Where a key or a click leads. `counts`: the steps of each slide. Going back to a slide shows it complete. */
/** `skip` says which slides are left out: moving goes past them (one that was opened on purpose is shown like any other). */
export function moveShow(at: ShowAt, counts: number[], move: ShowMove, skip: readonly boolean[] = []): ShowAt {
  const last = Math.max(0, counts.length - 1);
  const skips = counts.map((_, n) => !!skip[n]);
  const after = (n: number) => nextShown(skips, n, 1);
  const before = (n: number) => nextShown(skips, n, -1);
  const first = after(-1) ?? 0;
  const final = before(counts.length) ?? last;
  const slide = Math.min(at.slide, last);
  const count = counts[slide] ?? 0;
  const step = Math.min(at.step, count);
  const whole = (n: number) => ({ slide: n, step: counts[n] ?? 0 });
  const [on, back] = [after(slide), before(slide)];
  switch (move) {
    case "next":
      return step < count ? { slide, step: step + 1 } : on !== null ? { slide: on, step: 0 } : { slide, step };
    case "back":
      return step > 0 ? { slide, step: step - 1 } : back !== null ? whole(back) : { slide, step };
    case "nextSlide":
      return on !== null ? { slide: on, step: 0 } : whole(slide);
    case "prevSlide":
      return back !== null ? whole(back) : { slide, step: 0 };
    case "home":
      return { slide: first, step: 0 };
    case "end":
      return whole(final);
  }
}

/** Steps travel with their frame: a copy of an item without the frame it is shown on is a new item, always there. */
export function stepsForCopies(chosen: BoardItem[]): BoardItem[] {
  const frames = chosen.filter((i) => i.kind === "frame");
  return chosen.map((i) => {
    if (i.style?.step === undefined) return i;
    const at = spot(i);
    if (at && frames.some((f) => inside(f, at))) return i;
    const { step: _old, ...style } = i.style;
    return { ...i, style };
  });
}
