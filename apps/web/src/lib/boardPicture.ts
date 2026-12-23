/** What "Copy as picture" puts in the picture (no React). */
import { type BoardItem, type Box, inside, isBox } from "./board";
import { freezeArrows } from "./boardArrows";
import { withArrowsBetween } from "./boardCopy";

/** The presentation's background, in the light colours every exported picture uses. */
export const SLIDE_BACKGROUND = "#f7f7f5";

/** One frame: its area, edge to edge, as it is in the PDF. Anything else: what is selected (a frame with what is in it),
 *  the arrows between, with some room around. Comments are your own notes and are never in a picture. */
export function pictureOf(all: BoardItem[], sel: ReadonlySet<string>): { items: BoardItem[]; box?: Box } | null {
  const chosen = all.filter((i) => sel.has(i.id) && i.kind !== "comment");
  if (!chosen.length) return null;
  const only = chosen.length === 1 && chosen[0]!.kind === "frame" ? chosen[0]! : null;
  if (only) return { items: all.filter((i) => i.kind !== "comment"), box: { x: only.x, y: only.y, w: only.w, h: only.h } };
  const frames = chosen.filter((i) => i.kind === "frame");
  const within = all.filter((i) => isBox(i) && !sel.has(i.id) && frames.some((f) => inside(f, i)));
  return { items: freezeArrows(withArrowsBetween([...chosen, ...within], all), all) };
}
