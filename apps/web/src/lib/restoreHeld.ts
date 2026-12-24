/**
 * Text typed into a locked note or a locked board that was not saved when the data was restored. The page may save nothing
 * any more (what it shows is older than what was restored), so it keeps this text in memory only, for the owner to read and
 * copy, or to keep as a NEW LOCKED note or board. Those are the only writes made after a restore: they add, never replace.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { apiFetch } from "./bind";
import { itemText, newId } from "./board";
import { liveBoards } from "./boardHeld";
import { allSavers, isSecretNote, releaseSaver } from "./noteSaver";
import { isRestored, subscribeRestored } from "./restoreGuard";
import { copyKey } from "./recoveryCopy";

const saverOf = (noteId: string) => allSavers().find((s) => s.noteId === noteId);

/** Does this page hold unsaved text of this locked note? */
export const holdsSecret = (noteId: string): boolean => isSecretNote(noteId) && saverOf(noteId)?.unconfirmedBody !== undefined;

/** May an editor show it? Not after a restore, and never on a note that is not locked while the lock is closed. */
export function useTextHeldBack(noteId: string, locked: boolean): boolean {
  const qc = useQueryClient();
  const restored = useSyncExternalStore(subscribeRestored, isRestored);
  const lockOpen = useSyncExternalStore(
    (fn) => qc.getQueryCache().subscribe(fn),
    () => !!qc.getQueryData<{ unlocked?: boolean }>(["lock"])?.unlocked,
  );
  return holdsSecret(noteId) && (restored || (!locked && !lockOpen));
}

export interface Held {
  key: string;
  kind: "note" | "board";
  /** Shown only after the password was checked. */
  title: string;
  text: string;
  /** Store it as a new locked note or board, and stop holding it. */
  keep: () => Promise<string>;
}

async function add<T>(path: string, body?: unknown): Promise<T> {
  // only ever adds something new, so it is sent without the mark by which the server refuses a page from before a restore
  const res = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, { addsOnly: true });
  if (!res.ok) throw new Error(((await res.json().catch(() => null)) as { detail?: string } | null)?.detail ?? "It could not be saved.");
  return (await res.json()) as T;
}

export function heldAfterRestore(): Held[] {
  const notes: Held[] = allSavers()
    .filter((s) => !s.noteId.startsWith("book:") && holdsSecret(s.noteId))
    .map((s) => {
      const title = s.label ?? "Note";
      const text = s.unconfirmedBody!;
      return {
        key: `note:${s.noteId}`,
        kind: "note",
        title,
        text,
        keep: async () => {
          const made = await add<{ title: string }>("/api/notes", { title, copy_label: "unsaved copy", body: text, locked: true, client_key: copyKey(`restored:${s.noteId}`, title, text) });
          s.discard();
          releaseSaver(s.noteId);
          return made.title;
        },
      };
    });
  const boards: Held[] = liveBoards().flatMap(({ id, title, items, drop }) => {
    const written = items.filter((i) => itemText(i, {}).trim());
    if (!written.length) return [];
    return {
      key: `board:${id}`,
      kind: "board" as const,
      title,
      text: written.map((i) => itemText(i, {})).join("\n\n"),
      keep: async () => {
        const made = await add<{ id: string; title: string }>("/api/boards", { title: `${title} (unsaved copy)`.slice(0, 200) });
        await add(`/api/boards/${made.id}/lock`); // locked before any text goes in
        const upserts = written.map(({ kind, x, y, w, h, z, text, color, style }) => ({ id: newId(), kind: kind === "table" || kind === "text" || kind === "shape" || kind === "frame" ? kind : "sticky", x, y, w, h, z, text, color, style }));
        await add(`/api/boards/${made.id}/changes`, { upserts, deletes: [] });
        drop();
        return made.title;
      },
    };
  });
  return [...notes, ...boards];
}
