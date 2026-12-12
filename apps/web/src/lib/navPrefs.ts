import { useSyncExternalStore } from "react";
import { NAV_GROUPS, type NavItem } from "./nav";

/** Which sidebar items are shown and in what order (per device; a convenience, never data). Hidden items stay reachable from ⌘K and the G chords. */
export interface NavPrefs {
  /** Item ids in the order the user wants (within each group; groups keep their place). Unknown ids are dropped, new items go last. */
  order: string[];
  hidden: string[];
}

export const DEFAULT_NAV_PREFS: NavPrefs = { order: [], hidden: [] };
const KEY = "ppos.nav.v1";
const KNOWN = new Set(NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id as string)));

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string" && KNOWN.has(x)) : []);

/** Anything stored or imported: only known ids survive, once each. */
export function sanitizeNavPrefs(input: unknown): NavPrefs {
  const o = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  const uniq = (xs: string[]) => [...new Set(xs)];
  return { order: uniq(strings(o.order)), hidden: uniq(strings(o.hidden)) };
}

export interface ResolvedGroup {
  label: string;
  items: NavItem[];
}

/** The groups with the preferred order applied. `includeHidden` keeps hidden items (the Settings list shows them, dimmed). */
export function resolveNav(prefs: NavPrefs, includeHidden = false, groups = NAV_GROUPS): ResolvedGroup[] {
  const rank = (id: string, fallback: number) => {
    const i = prefs.order.indexOf(id);
    return i < 0 ? 10_000 + fallback : i;
  };
  return groups
    .map((g) => ({
      label: g.label,
      items: g.items
        .map((item, i) => ({ item, r: rank(item.id, i) }))
        .sort((a, b) => a.r - b.r)
        .map((x) => x.item)
        .filter((item) => includeHidden || !prefs.hidden.includes(item.id)),
    }))
    .filter((g) => g.items.length > 0);
}

/** Move an item one place up or down inside its group. Returns the new prefs (the same object when it cannot move). */
export function moveNavItem(prefs: NavPrefs, id: string, by: -1 | 1, groups = NAV_GROUPS): NavPrefs {
  const resolved = resolveNav(prefs, true, groups);
  const g = resolved.find((x) => x.items.some((i) => i.id === id));
  if (!g) return prefs;
  const ids = g.items.map((i) => i.id as string);
  const from = ids.indexOf(id);
  const to = from + by;
  if (to < 0 || to >= ids.length) return prefs;
  [ids[from], ids[to]] = [ids[to]!, ids[from]!];
  // the new full order: every group in turn, so moved items keep their relative place
  const order = resolved.flatMap((x) => (x === g ? ids : x.items.map((i) => i.id as string)));
  return { ...prefs, order };
}

export function toggleNavHidden(prefs: NavPrefs, id: string): NavPrefs {
  return { ...prefs, hidden: prefs.hidden.includes(id) ? prefs.hidden.filter((x) => x !== id) : [...prefs.hidden, id] };
}

/* ---- the store ---- */
const listeners = new Set<() => void>();
let cache: { raw: string | null; value: NavPrefs } | null = null;

function read(): NavPrefs {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: the last value written in this page */
  }
  if (cache && cache.raw === raw) return cache.value;
  let value = DEFAULT_NAV_PREFS;
  try {
    if (raw) value = sanitizeNavPrefs(JSON.parse(raw));
  } catch {
    /* corrupt: defaults */
  }
  cache = { raw, value };
  return value;
}

export function loadNavPrefs(): NavPrefs {
  return read();
}

export function setNavPrefs(next: NavPrefs) {
  const value = sanitizeNavPrefs(next);
  let raw: string | null = JSON.stringify(value);
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    raw = null; // not persisted: keep it for this page only
  }
  cache = { raw, value };
  listeners.forEach((l) => l());
}

export function useNavPrefs(): [NavPrefs, (next: NavPrefs) => void] {
  const prefs = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      window.addEventListener("storage", l);
      return () => {
        listeners.delete(l);
        window.removeEventListener("storage", l);
      };
    },
    read,
    () => DEFAULT_NAV_PREFS,
  );
  return [prefs, setNavPrefs];
}

export const NAV_PREFS_KEY = KEY;
