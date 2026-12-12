import { useEffect, useState, useSyncExternalStore } from "react";
import type { WeekendMode } from "./weekModel";

/** Per-viewer conveniences of the Week view. They live in localStorage only; every read and write is guarded. */
export type Density = "comfortable" | "compact";
export type Segment = "new" | "sprint" | "in_progress" | "blocked" | "done";
export const SEGMENTS: Segment[] = ["new", "sprint", "in_progress", "blocked", "done"];

export interface WeekPrefs {
  density: Density;
  hideDone: boolean;
  weekend: WeekendMode;
  /** Days (YYYY-MM-DD) whose "Done" group is folded. */
  collapsedDone: string[];
  segment: Segment;
  /** The Topics panel is folded away on its own. */
  panelCollapsed: boolean;
}

export const DEFAULT_PREFS: WeekPrefs = { density: "comfortable", hideDone: false, weekend: "auto", collapsedDone: [], segment: "new", panelCollapsed: false };
const KEY = "ppos.week.prefs.v1";

/** Reads stored preferences defensively: anything unknown or malformed falls back to its default. */
export function parsePrefs(raw: string | null): WeekPrefs {
  if (!raw) return DEFAULT_PREFS;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    return {
      density: o.density === "compact" ? "compact" : "comfortable",
      hideDone: o.hideDone === true,
      weekend: o.weekend === "show" || o.weekend === "fold" || o.weekend === "hide" ? o.weekend : "auto",
      collapsedDone: Array.isArray(o.collapsedDone) ? o.collapsedDone.filter((x): x is string => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x)).slice(-60) : [],
      segment: SEGMENTS.includes(o.segment as Segment) ? (o.segment as Segment) : "new",
      panelCollapsed: o.panelCollapsed === true,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/* The preferences are one module-level store: a write lands in localStorage at once (not inside a React updater), and
   the Week view and Settings both subscribe, so neither can lose or overwrite the other's change. */
const prefListeners = new Set<() => void>();
let prefCache: { raw: string | null; value: WeekPrefs } | null = null;

function read(): WeekPrefs {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    /* storage blocked: the last value written in this page */
    if (prefCache) return prefCache.value;
  }
  if (prefCache && prefCache.raw === raw) return prefCache.value;
  prefCache = { raw, value: parsePrefs(raw) };
  return prefCache.value;
}

export function updateWeekPrefs(patch: Partial<WeekPrefs>) {
  const next = { ...read(), ...patch };
  let raw: string | null = JSON.stringify(next);
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    raw = null; // private window or blocked storage: the choice lasts until the page closes
  }
  prefCache = { raw, value: next };
  prefListeners.forEach((l) => l());
}

export function useWeekPrefs(): [WeekPrefs, (patch: Partial<WeekPrefs>) => void] {
  const prefs = useSyncExternalStore(
    (l) => {
      prefListeners.add(l);
      window.addEventListener("storage", l);
      return () => {
        prefListeners.delete(l);
        window.removeEventListener("storage", l);
      };
    },
    read,
    () => DEFAULT_PREFS,
  );
  return [prefs, updateWeekPrefs];
}

/* ---- Focus mode: one flag shared by the app shell (hides the chrome) and the Week view (its toggle) ---- */

const FOCUS_KEY = "ppos.week.focus.v1";
const listeners = new Set<() => void>();
let focusOn: boolean | null = null;

function readFocus(): boolean {
  if (focusOn === null) {
    try {
      focusOn = localStorage.getItem(FOCUS_KEY) === "1";
    } catch {
      focusOn = false;
    }
  }
  return focusOn;
}

export function setFocusMode(on: boolean) {
  focusOn = on;
  try {
    localStorage.setItem(FOCUS_KEY, on ? "1" : "0");
  } catch {
    /* kept in memory only */
  }
  listeners.forEach((l) => l());
}

export const toggleFocusMode = () => setFocusMode(!readFocus());

export function useFocusMode(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    readFocus,
    () => false,
  );
}

/** A media query as state (wide screens, narrow bar mode...). */
export function useMedia(query: string): boolean {
  const [on, setOn] = useState(() => window.matchMedia?.(query)?.matches ?? false);
  useEffect(() => {
    const mq = window.matchMedia?.(query);
    if (!mq) return;
    const f = () => setOn(mq.matches);
    f();
    mq.addEventListener("change", f);
    return () => mq.removeEventListener("change", f);
  }, [query]);
  return on;
}
