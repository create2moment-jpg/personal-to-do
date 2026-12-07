import type { BoardItem } from "./board";

/** Items this tab edited that another tab deleted. The text typed there must survive until the user chooses Restore or Discard,
 *  even if the board is closed or the page reloaded first, so they are kept here (per board) until then. */
const key = (boardId: string) => `ppos-board-gone:${boardId}`;
const MAX = 50;
const MAX_AGE = 30 * 24 * 3600 * 1000;

export type GoneEntry = { at: number; item: BoardItem };

export function loadGone(boardId: string, now = Date.now(), store: Storage = localStorage): BoardItem[] {
  try {
    const rows = JSON.parse(store.getItem(key(boardId)) ?? "[]") as GoneEntry[];
    return rows.filter((r) => r && r.item && typeof r.item.id === "string" && now - r.at < MAX_AGE).map((r) => r.item);
  } catch {
    return [];
  }
}

/** Remember these items (replacing an earlier copy of the same id); the newest MAX are kept. */
export function addGone(boardId: string, items: BoardItem[], now = Date.now(), store: Storage = localStorage): void {
  try {
    const rows = loadGone(boardId, now, store).filter((i) => !items.some((n) => n.id === i.id)).map((item) => ({ at: now, item }));
    const next = [...rows, ...items.map((item) => ({ at: now, item }))].slice(-MAX);
    store.setItem(key(boardId), JSON.stringify(next));
  } catch {
    /* storage full or blocked: the toast still offers Restore while the page is open */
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

const PREFIX = "ppos-board-gone:";

/** Housekeeping: drop the stash of boards that no longer exist (`live` is the server's list of boards) and entries older than 30 days.
 *  Returns how many keys were removed. Call it only with a list the server really answered. */
export function sweepGone(live: Set<string>, now = Date.now(), store: Storage = localStorage): number {
  let removed = 0;
  try {
    const keys: string[] = [];
    for (let n = 0; n < store.length; n++) {
      const k = store.key(n);
      if (k?.startsWith(PREFIX)) keys.push(k);
    }
    for (const k of keys) {
      const id = k.slice(PREFIX.length);
      if (!live.has(id)) {
        store.removeItem(k);
        removed++;
        continue;
      }
      // a live board: keep only entries that are still fresh (the rest could never be offered again)
      const rows = JSON.parse(store.getItem(k) ?? "[]") as GoneEntry[];
      const fresh = rows.filter((r) => r && r.item && now - r.at < MAX_AGE);
      if (fresh.length === rows.length) continue;
      if (fresh.length) store.setItem(k, JSON.stringify(fresh));
      else store.removeItem(k);
      removed++;
    }
  } catch {
    /* storage blocked: nothing to sweep */
  }
  return removed;
}
