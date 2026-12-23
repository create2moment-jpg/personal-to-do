/** The Draw panel of each board: what is being written and its preview. In the memory of this page only, never in the
 *  browser's storage (the board may be locked); kept while the board is closed, so nothing written goes when you look elsewhere. */
import { useSyncExternalStore } from "react";
import type { Plan, DrawingRef } from "../../../lib/diagramBoard";

export interface DrawState {
  open: boolean;
  /** A new drawing being written. */
  text: string;
  /** A drawing being changed: which one, its text now and as it was when opened. */
  /** `took`: the text and what it was compared with, before and after "Take in their changes" (Undo goes between them). */
  edit: { ref: DrawingRef; text: string; was: string; took?: Record<"before" | "after", { text: string; was: string }> } | null;
  /** The preview on the canvas. */
  ghost: Plan | null;
}

const EMPTY: DrawState = { open: false, text: "", edit: null, ghost: null };
const states = new Map<string, DrawState>();
const listeners = new Set<() => void>();

export const drawState = (boardId: string) => states.get(boardId) ?? EMPTY;
export function setDraw(boardId: string, patch: Partial<DrawState>) {
  states.set(boardId, { ...drawState(boardId), ...patch });
  for (const l of listeners) l();
}
/** Forget everything written (the board was locked). */
export function forgetDraw(boardId: string) {
  if (!states.delete(boardId)) return;
  for (const l of listeners) l();
}
export function useDrawState(boardId: string): DrawState {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => drawState(boardId));
}

// closing or reloading the page asks first while something written here is not on a board
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if ([...states.values()].some((s) => s.text.trim() || (s.edit && s.edit.text !== s.edit.was))) e.preventDefault();
  });
