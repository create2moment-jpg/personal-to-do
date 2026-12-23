/** A sticky, a shape or a text becomes one of the others (no React). The item is the same one: its id, words with their format,
 *  arrows, group, comments, votes and place in the presentation all stay. */
import type { BoardItem } from "./board";
import { isIconItem } from "./boardShapes";
import { growToFit, sizeOf } from "./boardText";

export const TYPES = [
  ["sticky", "Sticky note"],
  ["rect", "Rectangle"],
  ["ellipse", "Ellipse"],
  ["diamond", "Diamond"],
  ["text", "Text"],
] as const;
export type ItemType = (typeof TYPES)[number][0];

export const canChangeType = (i: BoardItem) => i.kind === "sticky" || (i.kind === "shape" && !isIconItem(i)) || i.kind === "text";
export const typeOf = (i: BoardItem): ItemType => (i.kind === "shape" ? ((i.style.shape as ItemType | undefined) ?? "rect") : (i.kind as ItemType));

export function changeType(i: BoardItem, to: ItemType): BoardItem {
  if (!canChangeType(i) || typeOf(i) === to) return i;
  const kind: BoardItem["kind"] = to === "sticky" || to === "text" ? to : "shape";
  const { shape: _shape, size: _size, textSize: _textSize, ...style } = i.style;
  const size = sizeOf(i) === "m" ? undefined : sizeOf(i);
  const next: BoardItem = {
    ...i,
    kind,
    // a sticky without a colour is yellow and a shape without one is white: what was seen stays
    color: i.kind === "sticky" && !i.color ? "yellow" : i.color,
    style: { ...style, ...(kind === "shape" && { shape: to as "rect" | "ellipse" | "diamond" }), ...(size && (kind === "text" ? { textSize: size } : { size })) },
  };
  const grown = next.text.trim() ? growToFit(next) : null; // nothing is cut off: it gets taller when the words need it
  return grown ? { ...next, h: grown.h } : next;
}
