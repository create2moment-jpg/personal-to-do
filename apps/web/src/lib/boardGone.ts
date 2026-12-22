import type { BoardItem } from "./board";
import { registerUnsaved } from "./unsaved";

/** Items this tab edited that another tab deleted. The text typed there must survive until the user chooses Restore or Discard,
 *  even if the board is closed or the page reloaded first, so they are kept here (per board) until then. Nothing is removed by
 *  age or because the board is gone: only the user's choice (or deleting the board for good) clears it. */
const key = (boardId: string) => `ppos-board-gone:${boardId}`;

export type GoneEntry = { at: number; item: BoardItem };

/** A locked board's text is never written to browser storage: its entries live here, for as long as this page does. */
const secret = new Map<string, Map<string, BoardItem>>();
let guarded = false;
/** Closing or reloading the page would lose what is only held here, so the browser asks first. */
function guardPage() {
  if (guarded || typeof window === "undefined") return;
  guarded = true;
  registerUnsaved(() => hasMemoryGone());
  window.addEventListener("beforeunload", (e) => {
    if (!hasMemoryGone()) return;
    e.preventDefault();
    e.returnValue = "";
  });
}
export function hasMemoryGone(): boolean {
  return [...secret.values()].some((m) => m.size > 0);
}
export function addGoneInMemory(boardId: string, items: BoardItem[]): void {
  const m = secret.get(boardId) ?? new Map<string, BoardItem>();
  for (const i of items) m.set(i.id, i);
  secret.set(boardId, m);
  guardPage();
}

/** Entries in browser storage (for a locked board: only ones written before it was locked). */
export function storedGone(boardId: string, store: Storage = localStorage): BoardItem[] {
  try {
    const rows = JSON.parse(store.getItem(key(boardId)) ?? "[]") as GoneEntry[];
    return rows.filter((r) => r && r.item && typeof r.item.id === "string").map((r) => r.item);
  } catch {
    return [];
  }
}

/** Everything still waiting for Restore or Discard: stored and in memory (the newer memory copy wins). */
export function loadGone(boardId: string, _now = Date.now(), store: Storage = localStorage): BoardItem[] {
  const mem = secret.get(boardId);
  const kept = storedGone(boardId, store);
  return mem ? [...kept.filter((i) => !mem.has(i.id)), ...mem.values()] : kept;
}

/** Remember these items (replacing an earlier copy of the same id). Returns false when the browser's storage refused (full or
 *  blocked): older entries are never dropped to make room, so the caller must tell the user. */
export function addGone(boardId: string, items: BoardItem[], now = Date.now(), store: Storage = localStorage): boolean {
  try {
    const rows = storedGone(boardId, store).filter((i) => !items.some((n) => n.id === i.id)).map((item) => ({ at: now, item }));
    store.setItem(key(boardId), JSON.stringify([...rows, ...items.map((item) => ({ at: now, item }))]));
    return true;
  } catch {
    return false;
  }
}

export function clearGone(boardId: string, ids?: string[], store: Storage = localStorage): void {
  if (!ids) secret.delete(boardId);
  else for (const id of ids) secret.get(boardId)?.delete(id);
  try {
    if (!ids) return store.removeItem(key(boardId));
    const rest = (JSON.parse(store.getItem(key(boardId)) ?? "[]") as GoneEntry[]).filter((r) => !ids.includes(r.item.id));
    if (rest.length) store.setItem(key(boardId), JSON.stringify(rest));
    else store.removeItem(key(boardId));
  } catch {
    /* nothing to clear */
  }
}
