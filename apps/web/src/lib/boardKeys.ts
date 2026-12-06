/** Keyboard and screen-reader helpers for boards (no React). */
import { isBox, itemText, type BoardItem, type CardRef } from "./board";

export type Dir = "left" | "right" | "up" | "down";

const KIND_LABEL: Record<string, string> = {
  sticky: "Sticky note",
  text: "Text",
  shape: "Shape",
  frame: "Frame",
  card: "Card",
  image: "Image",
  table: "Table",
  drawing: "Drawing",
};

/** "Sticky note: Call the bank" — what a screen reader says for an item. */
export function itemLabel(i: BoardItem, refs: Record<string, CardRef> = {}): string {
  const kind = i.kind === "card" ? (i.ref_type === "task" ? "Task card" : "Note card") : (KIND_LABEL[i.kind] ?? i.kind);
  const text = itemText(i, refs).replace(/\s+/g, " ").trim().slice(0, 80);
  const empty = i.kind === "image" || i.kind === "drawing" ? "" : "empty";
  return `${kind}: ${text || empty}`.replace(/: $/, "") + (i.style?.pinned ? " (pinned)" : "");
}

/** Items a keyboard user can reach, in reading order (top to bottom, then left to right). */
export function focusable(items: BoardItem[]): BoardItem[] {
  return items.filter((i) => isBox(i)).sort((a, b) => a.y - b.y || a.x - b.x);
}

/** The nearest item in a direction from `fromId` (by centre), or null when there is none that way. */
export function neighbour(items: BoardItem[], fromId: string, dir: Dir): BoardItem | null {
  const list = focusable(items);
  const from = list.find((i) => i.id === fromId);
  if (!from) return list[0] ?? null;
  const cx = from.x + from.w / 2;
  const cy = from.y + from.h / 2;
  let best: BoardItem | null = null;
  let bestScore = Infinity;
  for (const i of list) {
    if (i.id === from.id) continue;
    const dx = i.x + i.w / 2 - cx;
    const dy = i.y + i.h / 2 - cy;
    const along = dir === "left" ? -dx : dir === "right" ? dx : dir === "up" ? -dy : dy;
    const across = dir === "left" || dir === "right" ? Math.abs(dy) : Math.abs(dx);
    if (along <= 0 || across > along * 2.5) continue; // not that way (within about 70 degrees of it)
    const score = along + across * 2;
    if (score < bestScore) {
      bestScore = score;
      best = i;
    }
  }
  return best;
}
