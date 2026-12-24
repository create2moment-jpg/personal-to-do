/**
 * Text typed into a locked note or a locked board that was not saved when the data was restored. The page may save nothing
 * any more (what it shows is older than what was restored), so it keeps this text in memory only, for the owner to read and
 * copy, or to keep as a NEW LOCKED note or board. Those are the only writes made after a restore: they add, never replace.
 */
import { useQueryClient } from "@tanstack/react-query";
import { useSyncExternalStore } from "react";
import { apiFetch } from "./bind";
import type { BoardItem } from "./board";
import { fillNewBoard, missingPictures, typedWords } from "./boardRescue";
import type { ChangesResult } from "./boardSync";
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
  /** What else it holds besides the words: strokes, pictures, removals. */
  also: string;
  /** Store it as a new locked note or board, and stop holding what arrived there. */
  keep: () => Promise<{ title: string; notKept: string } | void>;
  /** False: there is nothing to put on a new one (only removals), `keep` just lets go. */
  saves: boolean;
}

async function add<T>(path: string, body?: unknown): Promise<T> {
  // only ever adds something new, so it is sent without the mark by which the server refuses a page from before a restore
  const res = await apiFetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: body === undefined ? undefined : JSON.stringify(body) }, { addsOnly: true });
  if (!res.ok) throw Object.assign(new Error(((await res.json().catch(() => null)) as { detail?: string } | null)?.detail ?? "It could not be saved."), { status: res.status });
  return (await res.json()) as T;
}

const KINDS: Partial<Record<BoardItem["kind"], string>> = { drawing: "pen stroke", image: "picture", connector: "arrow", comment: "comment", card: "card" };
const count = (n: number, what: string) => `${n} ${what}${n === 1 ? "" : "s"}`;
/** "2 pen strokes, 1 picture" */
function named(items: BoardItem[]): string {
  const by = new Map<string, number>();
  for (const i of items) by.set(KINDS[i.kind] ?? "item", (by.get(KINDS[i.kind] ?? "item") ?? 0) + 1);
  return [...by].map(([what, n]) => count(n, what)).join(", ");
}
const removals = (n: number) => (n ? `${count(n, "removal")} cannot be carried to a new board: the restored board still has what you removed.` : "");

/** The new board made for a held one, so a try that was cut off goes on with it. */
const madeFor = new Map<string, { id: string; title: string }>();

async function keepBoard(key: string, title: string, items: BoardItem[], removed: number, drop: (taken: Set<string>) => void) {
  let made = madeFor.get(key);
  if (!made) {
    made = await add<{ id: string; title: string }>("/api/boards", { title: `${title} (unsaved copy)`.slice(0, 200), locked: true });
    madeFor.set(key, made);
  }
  const { id } = made;
  let result: Awaited<ReturnType<typeof fillNewBoard>>;
  try {
    result = await fillNewBoard(items, (upserts) => add<ChangesResult>(`/api/boards/${id}/changes`, { upserts, deletes: [] }));
  } catch (e) {
    if ((e as { status?: number }).status === 404) madeFor.delete(key); // it was deleted meanwhile: the next try makes another
    throw e;
  }
  const { onStickies, lost } = result;
  const noFile = await missingPictures(items.filter((i) => !lost.includes(i)));
  const notKept = [
    onStickies.length ? `${named(onStickies)} could only be kept as words on stickies.` : "",
    lost.length ? `Not kept, and still held here: ${named(lost)}.` : "",
    noFile ? `${count(noFile, "picture")} without a file on this computer.` : "",
    removals(removed),
  ];
  drop(new Set(items.filter((i) => !lost.includes(i)).map((i) => i.id)));
  if (!lost.length) madeFor.delete(key);
  return { title: made.title, notKept: notKept.filter(Boolean).join(" ") };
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
        also: "",
        saves: true,
        keep: async () => {
          const made = await add<{ title: string }>("/api/notes", { title, copy_label: "unsaved copy", body: text, locked: true, client_key: copyKey(`restored:${s.noteId}`, title, text) });
          s.discard();
          releaseSaver(s.noteId);
          return { title: made.title, notKept: "" };
        },
      };
    });
  const boards: Held[] = liveBoards().map(({ id, title, items, removed, drop }) => {
    const strokes = items.filter((i) => i.kind === "drawing" || i.kind === "image" || i.kind === "connector" || i.kind === "card");
    return {
      key: `board:${id}`,
      kind: "board",
      title,
      text: items.map(typedWords).filter(Boolean).join("\n\n"),
      also: [strokes.length ? `${named(strokes)}.` : "", removals(removed)].filter(Boolean).join(" "),
      saves: items.length > 0,
      keep: items.length ? () => keepBoard(`board:${id}`, title, items, removed, drop) : async () => drop(new Set()),
    };
  });
  return [...notes, ...boards];
}
