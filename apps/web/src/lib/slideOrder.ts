/** The order of the slides, which ones are left out, and their names, all kept on the frames themselves (no React).
 *  `style.slide` is a frame's place (1, 2, 3 …), written to every frame at once when the order is changed by hand. A board where
 *  no frame has one is in reading order, as it always was. `style.skip` leaves a slide out of the show and the PDF.
 *  A slide's name is the frame's title. */
import type { BoardItem } from "./board";

const placeOf = (f: BoardItem): number => (typeof f.style?.slide === "number" ? f.style.slide : Infinity);
export const isSkipped = (f: BoardItem): boolean => f.style?.skip === true;

/** `frames` in reading order, in the order set by hand. Frames without a place (drawn since) come after, in reading order,
 *  and so do two with the same place (a copy of a slide): the sort keeps the order it was given. */
export const bySetOrder = (frames: BoardItem[]): BoardItem[] => [...frames].sort((a, b) => Math.sign(placeOf(a) - placeOf(b)) || 0);

/** The list with `id` taken to position `to` (counted in the list as it is now: 0 is before the first, length after the last). */
export function movedTo(ids: string[], id: string, to: number): string[] {
  const from = ids.indexOf(id);
  if (from < 0) return ids;
  const out = ids.filter((x) => x !== id);
  out.splice(Math.max(0, Math.min(out.length, to > from ? to - 1 : to)), 0, id);
  return out;
}

/** Write the order `ids` onto the frames. Items that need no change stay the same objects. */
export function withOrder(items: BoardItem[], ids: string[]): BoardItem[] {
  const at = new Map(ids.map((id, n) => [id, n + 1]));
  return items.map((i) => {
    const n = at.get(i.id);
    return n === undefined || i.style?.slide === n ? i : { ...i, style: { ...i.style, slide: n } };
  });
}

/** The nearest slide from `from` going `dir` that is not left out, or null. */
export function nextShown(skip: readonly boolean[], from: number, dir: 1 | -1): number | null {
  for (let n = from + dir; n >= 0 && n < skip.length; n += dir) if (!skip[n]) return n;
  return null;
}

/** The number each slide is shown with (1, 2, 3 … over the ones that are not left out; null for one that is). */
export function slideNumbers(skip: readonly boolean[]): (number | null)[] {
  let n = 0;
  return skip.map((s) => (s ? null : ++n));
}

/** What to keep when text typed in the panel is committed: `was` is what was there when the typing began, `now` what is there
 *  at this moment (another window may have saved meanwhile). Neither side's words are ever dropped. */
export function joinEdits(was: string, now: string, mine: string, between: string): string {
  if (mine === was || mine === now) return now;
  if (now === was || !now.trim()) return mine;
  if (!mine.trim()) return now; // cleared here while somebody else wrote: what they wrote stays
  return `${now}${between}${mine}`;
}
