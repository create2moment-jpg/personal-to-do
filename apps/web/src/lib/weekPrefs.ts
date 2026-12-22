import { useEffect, useState, useSyncExternalStore } from "react";
import { getEffectiveLayout, subscribeLayout, updateActive } from "./layoutStore";
import { normalizeWeek } from "./layoutModel";
import { clampGridRem, clampTray, DEFAULT_DAY_WEIGHTS, DEFAULT_ROWS, sanitizeDayWeights, sanitizeRows, TRAY_REM, type RowWeights, type WeekendMode } from "./weekModel";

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
  /** Lanes: a status x day grid filling the screen. Cards: a column per day (the earlier layout). */
  layout: WeekLayout;
  /** Lanes: the relative heights of the In progress, Planned and Done rows. */
  laneRows: RowWeights;
  /** Lanes: the Done row is folded to a thin strip. */
  doneRowFolded: boolean;
  /** Lanes: the tray of unscheduled work under the grid is open. */
  trayOpen: boolean;
  /** Lanes: how tall the open tray is, in rem. */
  trayRem: number;
  /** A width multiplier per weekday (Mon = 0), set by dragging the handles between the days. */
  dayWeights: number[];
  /** Cards: the grid's own height in rem (null = fill the window). */
  gridRem: number | null;
  /** The Topics panel / tray is hidden altogether (the "Show" menu). */
  panelHidden: boolean;
  /** Topics segments that are not shown. */
  segmentsOff: Segment[];
  /** A very wide screen may lay the Topics segments out as columns; off unless chosen. */
  segmentColumns: boolean;
  /** Cards show the bullet points of the description (and let you tick and add them). */
  bullets: boolean;
}
export type WeekLayout = "lanes" | "cards";

export const DEFAULT_PREFS: WeekPrefs = {
  density: "comfortable", hideDone: false, weekend: "auto", collapsedDone: [], segment: "new", panelCollapsed: false,
  layout: "lanes", laneRows: DEFAULT_ROWS, doneRowFolded: false, trayOpen: true, trayRem: TRAY_REM.def,
  dayWeights: [...DEFAULT_DAY_WEIGHTS], gridRem: null, panelHidden: false, segmentsOff: [], segmentColumns: false, bullets: true,
};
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
      layout: o.layout === "cards" ? "cards" : "lanes",
      laneRows: sanitizeRows(o.laneRows),
      doneRowFolded: o.doneRowFolded === true,
      trayOpen: o.trayOpen !== false,
      trayRem: clampTray(o.trayRem),
      dayWeights: sanitizeDayWeights(o.dayWeights),
      gridRem: clampGridRem(o.gridRem),
      panelHidden: o.panelHidden === true,
      segmentsOff: Array.isArray(o.segmentsOff) ? SEGMENTS.filter((s) => (o.segmentsOff as unknown[]).includes(s)).slice(0, SEGMENTS.length - 1) : [],
      segmentColumns: o.segmentColumns === true,
      bullets: o.bullets !== false,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

/* The preferences are one module-level store: a write lands in localStorage at once (not inside a React updater), and
   the Week view and Settings both subscribe, so neither can lose or overwrite the other's change.
   The sizes (lane heights, day widths, tray height, hidden segments) belong to the active layout: they are read from it and
   written to it. The old keys keep their last values and are no longer read for those fields. */
const prefListeners = new Set<() => void>();
let prefCache: { raw: string | null; value: WeekPrefs } | null = null;
let combined: { legacy: WeekPrefs; sizes: unknown; value: WeekPrefs } | null = null;

/** The fields of the Week preferences that are part of a layout. */
const LAYOUT_FIELDS = ["laneRows", "dayWeights", "trayRem", "gridRem", "segmentsOff", "panelHidden"] as const;

function readLegacy(): WeekPrefs {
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

function read(): WeekPrefs {
  const legacy = readLegacy();
  const sizes = getEffectiveLayout().week;
  if (combined && combined.legacy === legacy && combined.sizes === sizes) return combined.value;
  combined = { legacy, sizes, value: { ...legacy, ...sizes } };
  return combined.value;
}

export const loadWeekPrefs = read;

export function updateWeekPrefs(patch: Partial<WeekPrefs>) {
  const sizes: Record<string, unknown> = {};
  const rest: Partial<WeekPrefs> = {};
  for (const [k, v] of Object.entries(patch)) {
    if ((LAYOUT_FIELDS as readonly string[]).includes(k)) sizes[k] = v;
    else (rest as Record<string, unknown>)[k] = v;
  }
  if (Object.keys(sizes).length) updateActive((l) => ({ ...l, week: normalizeWeek({ ...l.week, ...sizes }) }));
  if (Object.keys(rest).length) {
    const next = { ...readLegacy(), ...rest };
    let raw: string | null = JSON.stringify(next);
    try {
      localStorage.setItem(KEY, raw);
    } catch {
      raw = null; // private window or blocked storage: the choice lasts until the page closes
    }
    prefCache = { raw, value: next };
  }
  prefListeners.forEach((l) => l());
}

export function useWeekPrefs(): [WeekPrefs, (patch: Partial<WeekPrefs>) => void] {
  const prefs = useSyncExternalStore(
    (l) => {
      prefListeners.add(l);
      const off = subscribeLayout(l);
      window.addEventListener("storage", l);
      return () => {
        prefListeners.delete(l);
        off();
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
