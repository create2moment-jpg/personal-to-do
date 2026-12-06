/** Which note sits in the second ("beside") pane of the Notes view. A per-browser convenience only. */
export const BESIDE_KEY = "ppos-notes-beside";

type Store = Pick<Storage, "getItem" | "setItem" | "removeItem">;

const defaultStore = (): Store | null => {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
};

export function loadBeside(store: Store | null = defaultStore()): string | null {
  try {
    return store?.getItem(BESIDE_KEY) || null;
  } catch {
    return null;
  }
}

export function saveBeside(id: string | null, store: Store | null = defaultStore()) {
  try {
    if (id) store?.setItem(BESIDE_KEY, id);
    else store?.removeItem(BESIDE_KEY);
  } catch {
    /* storage can be blocked; the split just is not remembered */
  }
}

/** The beside note only counts when a real note is open as the main one and it is a different note. */
export function effectiveBeside(main: string | undefined, beside: string | null, graph: string): string | null {
  if (!main || main === graph || !beside || beside === graph || beside === main) return null;
  return beside;
}

/** Notes the "Open beside" picker offers: not the current one, matching the filter, title order as given. */
export function pickerMatches<T extends { id: string; title: string }>(titles: T[], currentId: string, query: string): T[] {
  const q = query.trim().toLowerCase();
  return titles.filter((t) => t.id !== currentId && (!q || t.title.toLowerCase().includes(q)));
}

/** A click that asks for "beside": Ctrl/Cmd (or Shift, for list rows). */
export const wantsBeside = (e: { ctrlKey: boolean; metaKey: boolean; shiftKey?: boolean }, allowShift = false) => e.ctrlKey || e.metaKey || (allowShift && !!e.shiftKey);
