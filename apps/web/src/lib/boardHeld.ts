import { type BoardItem, type BoardMeta, itemText } from "./board";
import type { Outbox } from "./boardSync";
import { onUnlocked } from "./lock";
import { registerUnsaved } from "./unsaved";

/** Unsaved changes of a LOCKED board that is no longer on screen. They are never written to browser storage, so they live here,
 *  for as long as this page does: the board's screen hands them over when it closes and takes them back when it opens again. */
export interface HeldEdits {
  /** What is unsaved right now (null: everything has been saved since). */
  box: () => Outbox | null;
  meta: BoardMeta | null;
  /** The whole board as it was on screen, for "Restore as a new board" when it was deleted for good. */
  items: () => BoardItem[];
  /** Stored copies of closed tabs whose edits are part of `box`: removed only once the server has them. */
  adopted: { key: string; tab: string; box?: Outbox | null }[];
  /** Try to save again (after unlocking somewhere else in the app). */
  retry: () => void;
  /** Somebody else holds these edits from now on (or the user discarded them): the old screen must not send them any more. */
  stop: () => void;
}

/** The words in unsaved edits, to show what a "Discard" threw away. */
export function heldText(box: Outbox): string {
  const texts = box.up.filter((u) => u.item.text !== (u.base?.item.text ?? "")).map((u) => itemText(u.item, {}).replace(/\s+/g, " ").trim());
  return texts.filter(Boolean).map((t) => `“${t.length > 160 ? `${t.slice(0, 160)}…` : t}”`).join(", ");
}

const held = new Map<string, HeldEdits>();
/** What a locked board has not saved: the changed items as they are now, and how many were removed. */
export interface LiveBoard {
  title: string;
  items: BoardItem[];
  removed: number;
  /** These are stored somewhere now. */
  drop: (taken: Set<string>) => void;
}
const screens = new Map<string, () => LiveBoard | null>();
export function watchBoard(boardId: string, read: () => LiveBoard | null): () => void {
  screens.set(boardId, read);
  return () => void (screens.get(boardId) === read && screens.delete(boardId));
}
export const without = (box: Outbox, taken: Set<string>): Outbox => ({ ...box, up: box.up.filter((u) => !taken.has(u.item.id)) });
/** Unsaved changes of locked boards, whether their screen is open or not. */
export function liveBoards(): (LiveBoard & { id: string })[] {
  const out = [...screens].flatMap(([id, read]) => {
    const b = read();
    return b ? [{ id, ...b }] : [];
  });
  for (const [id, h] of held) {
    const box = h.box();
    if (out.some((b) => b.id === id) || !full(box)) continue;
    const drop = (taken: Set<string>) => {
      const left = takeHeldEdits(id);
      if (!left) return;
      const rest = without(left.box, taken);
      holdEdits(id, { box: () => rest, meta: left.meta, items: () => left.items, adopted: left.adopted, retry: () => undefined, stop: () => undefined });
    };
    out.push({ id, title: h.meta?.title ?? "Locked board", items: box.up.map((u) => u.item), removed: box.del.length, drop });
  }
  return out;
}
const watchers = new Set<(boardId: string) => void>();
let guarded = false;

const full = (box: Outbox | null): box is Outbox => !!box && box.up.length + box.del.length > 0;

/** Closing or reloading the page would lose what is only held here, so the browser asks first. */
function guardPage() {
  if (guarded || typeof window === "undefined") return;
  guarded = true;
  registerUnsaved(asksFirst);
  onUnlocked(() => {
    for (const h of [...held.values()]) h.retry();
  });
  window.addEventListener("beforeunload", (e) => {
    if (!asksFirst()) return;
    e.preventDefault();
    e.returnValue = "";
  });
}

export function holdEdits(boardId: string, edits: HeldEdits): void {
  if (!full(edits.box())) return;
  held.set(boardId, edits);
  guardPage();
}
/** Boards whose edits were discarded a moment ago: while that can be undone, closing the page would end it, so it asks. */
const undoable = new Set<string>();
export function setUndoable(boardId: string, on: boolean): void {
  if (on) undoable.add(boardId);
  else undoable.delete(boardId);
  guardPage();
}
const asksFirst = () => undoable.size > 0 || hasHeldEdits();
/** The board is opened again: its edits belong to that screen now. */
export function takeHeldEdits(boardId: string): (Omit<HeldEdits, "box" | "items"> & { box: Outbox; items: BoardItem[] }) | null {
  const h = held.get(boardId);
  if (!h) return null;
  const box = h.box();
  const items = h.items();
  held.delete(boardId);
  h.stop();
  for (const w of watchers) w(boardId);
  return full(box) ? { ...h, box, items } : null;
}
/** A save finished: forget the board if nothing is left to save. */
export function checkHeldEdits(boardId: string): void {
  const h = held.get(boardId);
  if (!h || full(h.box())) return;
  held.delete(boardId);
  for (const w of watchers) w(boardId);
}
export const isHeld = (boardId: string): boolean => full(held.get(boardId)?.box() ?? null);
export function hasHeldEdits(): boolean {
  return [...held.keys()].some(isHeld);
}
/** Told when a board's edits are no longer waiting here (saved, taken back or discarded). */
export function onHeldReleased(fn: (boardId: string) => void): () => void {
  watchers.add(fn);
  return () => void watchers.delete(fn);
}
