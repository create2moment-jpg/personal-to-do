/** Links to one item of a board, `#/boards/<board>~<item>` (no React). */
import { center, clampView, commentAnchor, type BoardItem } from "./board";

export function parseBoardArg(arg: string | undefined): { boardId?: string; itemId?: string } {
  const [boardId, itemId] = (arg ?? "").split("~");
  return { boardId: boardId || undefined, itemId: itemId || undefined };
}

/** The view that shows an item in the middle of the screen (a frame larger than the screen: all of it), or null when it is not there. */
export function viewAt(items: BoardItem[], itemId: string, screen: { w: number; h: number }, zoom = 1): { x: number; y: number; zoom: number } | null {
  const item = items.find((i) => i.id === itemId);
  if (!item) return null;
  let c = center(item);
  let z = Math.max(zoom, 0.8);
  if (item.kind === "comment") {
    c = commentAnchor(item, items);
  } else if (item.kind === "connector") {
    const a = items.find((i) => i.id === item.from_id);
    const b = items.find((i) => i.id === item.to_id);
    if (!a || !b) return null;
    c = { x: (center(a).x + center(b).x) / 2, y: (center(a).y + center(b).y) / 2 };
  } else if (item.w > 0 && item.h > 0) {
    z = Math.min(z, (screen.w * 0.9) / item.w, (screen.h * 0.9) / item.h);
  }
  z = Math.max(0.05, z);
  return clampView({ x: screen.w / 2 - c.x * z, y: screen.h / 2 - c.y * z, zoom: z }, screen.w, screen.h);
}
