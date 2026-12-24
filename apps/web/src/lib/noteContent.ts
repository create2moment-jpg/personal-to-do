import { ApiError, request } from "./api";
import { placeScore } from "./noteHomes";
import { isRestored, isRestoredError } from "./restoreGuard";
import type { Note } from "./types";

/** Moving a part of a note into another one: the calls and the pure rules (no React here). */

export interface NoteOutline {
  id: string;
  title: string;
  rev: number;
  locked: boolean;
  /** The lock is closed: nothing can go in. */
  sealed: boolean;
  headings: { level: number; text: string }[];
}
interface Step {
  id: string;
  rev: number;
  version: number;
}
export interface ContentUndo {
  source: Step | null;
  target: Step | null;
  created: string | null;
  created_rev: number;
  links: Step[];
  key: string;
}
export interface ContentMoved {
  source: Note;
  target: Note;
  undo: ContentUndo;
  links_updated: number;
  links_kept: number;
  links_locked: number;
}
export interface ContentMove {
  source_id: string;
  source_rev: number;
  piece: string;
  /** The source's text without the piece; null: a copy. */
  left: string | null;
  link: string;
  target_id: string | null;
  target_rev: number | null;
  title: string;
  under: number | null;
  allow_locked: boolean;
  /** Sent again with the same key after a lost answer, it is done once. */
  key: string;
}

export interface ContentAdded {
  target: Note;
  undo: ContentUndo;
}
export const contentApi = {
  add: (a: { target_id: string; target_rev: number; piece: string; key: string }) => request<ContentAdded>("POST", "/api/notes/content/add", a),
  outline: (id: string) => request<NoteOutline>("GET", `/api/notes/${id}/outline`),
  move: (m: ContentMove) => request<ContentMoved>("POST", "/api/notes/content/move", m),
  undo: (u: ContentUndo) => request<{ links_kept: number }>("POST", "/api/notes/content/undo", u),
};

/** The answer never came, and nobody can tell whether the step was done. */
export class UnclearError extends Error {}

/** No answer from the app itself: the step may have been done all the same. */
const isLost = (e: unknown) => !(e instanceof ApiError) || e.status >= 500;

/**
 * Send a step that has a key until there is a real answer: the server does it once, and answers again with what it did.
 * An error that comes out of here means that nothing was done; `UnclearError`: that nobody knows.
 */
export async function untilAnswered<T>(send: () => Promise<T>, waiting: () => void, wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))): Promise<T> {
  let lost = 0;
  let broken = 0; // answers that are only an error page, one after the other
  for (;;) {
    if (isRestored()) {
      if (!lost) return send(); // says that the page must be loaded again; nothing goes out
      throw new UnclearError();
    }
    try {
      return await send();
    } catch (e) {
      if (isRestoredError(e)) throw lost ? new UnclearError() : e; // this one was refused; an earlier one may have been done
      if (!isLost(e)) {
        if (lost && [401, 403, 429].includes((e as ApiError).status)) throw new UnclearError(); // refused at the door: the step itself was not looked at
        throw e;
      }
      broken = e instanceof ApiError ? broken + 1 : 0;
      if (broken >= 4) throw new UnclearError();
      if (++lost === 2) waiting();
      await wait(Math.min(5000, 300 * 2 ** (lost - 1)));
    }
  }
}

/** Where the text goes, as chosen in the dialog. */
export type TextTarget =
  | { kind: "new"; title: string; link: boolean }
  | { kind: "note"; note: NoteOutline; under: number | null; link: boolean; allowLocked: boolean };

export interface TitleRow {
  id: string;
  title: string;
}

/** Notes to choose from (they come newest first): the recent ones, or those that hold every typed word, best fit first. */
export function rankNotes(all: TitleRow[], typed: string, selfId: string): TitleRow[] {
  const others = all.filter((t) => t.id !== selfId);
  if (!typed.trim()) return others.slice(0, 8);
  return others
    .map((t, i) => ({ t, i, score: placeScore(t.title, t.title, typed) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
    .slice(0, 50)
    .map((x) => x.t);
}

const key = (t: string) => t.split(/\s+/).filter(Boolean).join(" ").toLowerCase();

/** A title no other note has: "Plan", "Plan (2)", … */
export function freeTitle(wanted: string, all: TitleRow[]): string {
  const taken = new Set(all.map((t) => key(t.title)));
  const base = wanted.split(/\s+/).filter(Boolean).join(" ").slice(0, 120).trim() || "Untitled";
  if (!taken.has(key(base))) return base;
  for (let n = 2; ; n++) if (!taken.has(key(`${base} (${n})`))) return `${base} (${n})`;
}

/** Can `[[…]]` name this title or heading as it is? */
const linkable = (name: string) => !!name.trim() && !/[[\]|#\n\\]/.test(name);

/** The link left where the text was; null when no link can point there for sure. */
export function linkTo(title: string, heading: string | null, all: TitleRow[], isNew = false): string | null {
  const same = all.filter((t) => key(t.title) === key(title)).length;
  if (!linkable(title) || same > (isNew ? 0 : 1)) return null;
  return `[[${title}${heading && linkable(heading) ? `#${heading}` : ""}]]`;
}

const REMEMBER = "ppos.notes.leave-link";
export const leavesLink = (): boolean => {
  try {
    return localStorage.getItem(REMEMBER) === "1";
  } catch {
    return false;
  }
};
export const rememberLink = (on: boolean) => {
  try {
    localStorage.setItem(REMEMBER, on ? "1" : "0");
  } catch {
    /* private window: asked again next time */
  }
};
