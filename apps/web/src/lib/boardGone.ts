import type { BoardItem } from "./board";

/** Items this tab edited that another tab deleted. The text typed there must survive until the user chooses Restore or Discard,
 *  even if the board is closed or the page reloaded first, so they are kept here (per board) until then. Nothing is removed by
 *  age or because the board is gone: only the user's choice (or deleting the board for good) clears it. */
const key = (boardId: string) => `ppos-board-gone:${boardId}`;

export type GoneEntry = { at: number; item: BoardItem };

export function loadGone(boardId: string, _now = Date.now(), store: Storage = localStorage): BoardItem[] {
  try {
    const rows = JSON.parse(store.getItem(key(boardId)) ?? "[]") as GoneEntry[];
    return rows.filter((r) => r && r.item && typeof r.item.id === "string").map((r) => r.item);
  } catch {
    return [];
  }
}

/** Remember these items (replacing an earlier copy of the same id). Returns false when the browser's storage refused (full or
 *  blocked): older entries are never dropped to make room, so the caller must tell the user. */
export function addGone(boardId: string, items: BoardItem[], now = Date.now(), store: Storage = localStorage): boolean {
  try {
    const rows = loadGone(boardId, now, store).filter((i) => !items.some((n) => n.id === i.id)).map((item) => ({ at: now, item }));
    store.setItem(key(boardId), JSON.stringify([...rows, ...items.map((item) => ({ at: now, item }))]));
    return true;
  } catch {
    return false;
  }
}

export function clearGone(boardId: string, ids?: string[], store: Storage = localStorage): void {
  try {
    if (!ids) return store.removeItem(key(boardId));
    const rest = (JSON.parse(store.getItem(key(boardId)) ?? "[]") as GoneEntry[]).filter((r) => !ids.includes(r.item.id));
    if (rest.length) store.setItem(key(boardId), JSON.stringify(rest));
    else store.removeItem(key(boardId));
  } catch {
    /* nothing to clear */
  }
}
