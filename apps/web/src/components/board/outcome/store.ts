import { useSyncExternalStore } from "react";
import type { DroppedOut, SourceOut } from "../../../lib/api.gen";
import type { Draft } from "./model";

/** A suggestion of the helper. `edited`: the person wrote in it, so only the person removes it. */
export interface Theme { key: string; name: string; ids: string[]; edited?: boolean }
export interface Idea { key: string; text: string; ids: string[]; edited?: boolean }
export interface Point { key: string; text: string; ids: string[]; flag: string | null; edited?: boolean }
export interface Summary { title: string; points: Point[]; dropped: DroppedOut[]; edited?: boolean }
export type Ask = "themes" | "ideas" | "summary";

export interface OutcomeState {
  /** The open "Turn into…" preview, and the ones closed with edits in them (by the items they are about). */
  turn: Draft | null;
  kept: Record<string, Draft>;
  panel: boolean;
  /** The "mind map of a note" dialog of this board is open. */
  mindmap: boolean;
  busy: Ask | null;
  /** The request being waited for; an answer to an older one is dropped. */
  run: number;
  error: { ask: Ask; text: string } | null;
  about: { ask: Ask; read: number; notRead: number; shortened: number; locked?: number } | null;
  /** The last question that brought nothing. */
  nothing: Ask | null;
  themes: Theme[];
  ideas: Idea[];
  summary: Summary | null;
  sources: Record<string, SourceOut>;
}

const EMPTY: OutcomeState = { turn: null, kept: {}, panel: false, mindmap: false, busy: null, run: 0, error: null, about: null, nothing: null, themes: [], ideas: [], summary: null, sources: {} };

/**
 * What is being prepared for each board: previews and suggestions. In the memory of this page only, never in the browser's
 * storage (the board may be locked), and kept while the board is closed, so nothing written in them goes when you look elsewhere.
 */
const states = new Map<string, OutcomeState>();
const listeners = new Set<() => void>();

export const outcomeState = (boardId: string) => states.get(boardId) ?? EMPTY;
export function setOutcome(boardId: string, patch: Partial<OutcomeState> | ((s: OutcomeState) => Partial<OutcomeState>)) {
  const s = outcomeState(boardId);
  states.set(boardId, { ...s, ...(typeof patch === "function" ? patch(s) : patch) });
  for (const l of listeners) l();
}
export function useOutcomeState(boardId: string): OutcomeState {
  return useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), () => outcomeState(boardId));
}

const written = (s: OutcomeState) => !!s.turn?.edited || Object.keys(s.kept).length > 0 || [...s.themes, ...s.ideas].some((x) => x.edited) || !!s.summary?.edited || !!s.summary?.points.some((p) => p.edited);
export const hasWritten = () => [...states.values()].some(written);

// closing or reloading the page asks first while something written here is neither saved nor left
if (typeof window !== "undefined")
  window.addEventListener("beforeunload", (e) => {
    if (hasWritten()) e.preventDefault();
  });
