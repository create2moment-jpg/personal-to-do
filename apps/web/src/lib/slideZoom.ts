/** Zoom while presenting (no React): which thing is meant, and how near to go. */
import { type BoardItem, type Box, fitBox, inside } from "./board";

const CAN = new Set(["sticky", "text", "shape", "card", "image", "table", "drawing"]);

/** The item of this slide at a point of the board: the one on top. Frames, arrows, comments and what has not been shown yet
 *  do not count. */
export function itemAt(items: BoardItem[], hidden: ReadonlySet<string>, slide: Box & { id: string | null }, x: number, y: number): BoardItem | null {
  let found: BoardItem | null = null;
  for (const i of items) {
    if (!CAN.has(i.kind) || hidden.has(i.id) || (slide.id && !inside(slide, i))) continue;
    if (x < i.x || x > i.x + i.w || y < i.y || y > i.y + i.h) continue;
    if (!found || i.z >= found.z) found = i;
  }
  return found;
}

/** The view on one item: it fills the screen with air around it, as near as the board itself can zoom (4×). */
export function zoomView(item: Box, slide: Box, screen: { w: number; h: number }) {
  const whole = fitBox(slide, screen.w, screen.h, 64).zoom;
  return fitBox(item, screen.w, screen.h, 96, Math.max(whole, 4));
}
