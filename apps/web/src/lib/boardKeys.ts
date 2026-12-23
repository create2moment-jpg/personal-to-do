/** Keyboard and screen-reader helpers for boards (no React). */
import { arrowShape } from "./boardArrows";
import { iconWords } from "./boardIcons";
import { isBox, itemWords, type BoardItem, type CardRef } from "./board";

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
  const kind = i.style?.shape === "icon" ? `Icon ${iconWords(String(i.style.icon ?? ""))}`.trim() : i.kind === "card" ? (i.ref_type === "task" ? "Task card" : "Note card") : (KIND_LABEL[i.kind] ?? i.kind);
  const text = itemWords(i, refs).replace(/\s+/g, " ").trim().slice(0, 80);
  const empty = i.kind === "image" || i.kind === "drawing" ? "" : "empty";
  return `${kind}: ${text || empty}`.replace(/: $/, "") + (i.style?.pinned ? " (pinned)" : "") + (i.style?.group ? " (in a group)" : "");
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

/** Everything a keyboard user can step through with Page Down / Page Up: boxes in reading order, then arrows, then comments. */
export function stops(items: BoardItem[]): BoardItem[] {
  const byId = new Map(items.map((i) => [i.id, i]));
  const mid = (c: BoardItem) => arrowShape(c, byId)?.mid ?? { x: 0, y: 0 };
  const links = items
    .filter((i) => i.kind === "connector")
    .sort((a, b) => mid(a).y - mid(b).y || mid(a).x - mid(b).x);
  const comments = items.filter((i) => i.kind === "comment").sort((a, b) => a.z - b.z);
  return [...focusable(items), ...links, ...comments];
}

/** The next (or previous) stop after `fromId` (the first one when nothing is current); wraps around. */
export function stepStop(items: BoardItem[], fromId: string | null, delta: 1 | -1): BoardItem | null {
  const list = stops(items);
  if (!list.length) return null;
  const at = list.findIndex((i) => i.id === fromId);
  if (at < 0) return delta === 1 ? list[0]! : list[list.length - 1]!;
  return list[(at + delta + list.length) % list.length]!;
}

/** What a screen reader says for an arrow or a comment (itemLabel covers boxes). */
export function stopLabel(i: BoardItem, items: BoardItem[], refs: Record<string, CardRef> = {}): string {
  const byId = new Map(items.map((x) => [x.id, x]));
  const name = (id: string | null) => {
    const t = id ? byId.get(id) : undefined;
    return t ? itemLabel(t, refs).replace(/^[^:]+: ?/, "") || itemLabel(t, refs) : "nothing";
  };
  if (i.kind === "connector") return `Arrow from ${i.from_id ? name(i.from_id) : "a loose end"} to ${i.to_id ? name(i.to_id) : "a loose end"}${i.text ? `: ${i.text}` : ""}`;
  if (i.kind === "comment") return `Comment on ${name(i.to_id)}: ${i.text.replace(/\s+/g, " ").trim().slice(0, 80) || "empty"}`;
  return itemLabel(i, refs);
}
