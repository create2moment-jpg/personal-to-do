/** Make room (no React): a line is put on the board, and what is right of it (or below it) moves further out. */
import { type BoardItem, isBox, isPinned } from "./board";
import { loosePoint, moveEnd } from "./boardArrows";

export type Axis = "x" | "y";

/** `items` with `by` board units of room at `at`. An item moves when its middle is past the line. A frame that starts past the line
 *  moves; one the line cuts grows instead. Pinned items stay. Arrows follow their items; loose ends and free comments past the
 *  line move too. Room is only made, never taken (`by` below zero changes nothing). */
export function makeRoom(items: BoardItem[], axis: Axis, at: number, by: number): BoardItem[] {
  if (!(by > 0)) return items;
  const size = axis === "x" ? "w" : "h";
  const shifted = <T extends { x: number; y: number }>(p: T): T => ({ ...p, [axis]: p[axis] + by });
  return items.map((i) => {
    if (i.kind === "connector") {
      let c = i;
      for (const end of ["from", "to"] as const) {
        const p = loosePoint(i, end);
        if (p && p[axis] >= at) c = moveEnd(c, end, shifted(p));
      }
      return c;
    }
    if (i.kind === "comment") return !i.to_id && i[axis] >= at ? shifted(i) : i;
    if (!isBox(i) || isPinned(i)) return i;
    if (i.kind === "frame") {
      if (i[axis] >= at) return shifted(i);
      return i[axis] + i[size] > at ? { ...i, [size]: i[size] + by } : i;
    }
    return i[axis] + i[size] / 2 >= at ? shifted(i) : i;
  });
}
