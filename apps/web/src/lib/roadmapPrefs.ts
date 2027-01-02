import { useSyncExternalStore } from "react";
import { type ExpandLevel, KINDS } from "./roadmap";
import type { TaskKind } from "./types";

/** Per-viewer conveniences of the Roadmap view (how far it is opened, which columns show). localStorage only; every access is guarded. */
export type ColId = "status" | "progress" | "count" | "estimate" | "dates" | "project" | "priority";

export const COLUMNS: { id: ColId; label: string; defaultRem: number; minRem: number }[] = [
  { id: "status", label: "Status", defaultRem: 8.5, minRem: 8 },
  { id: "progress", label: "Progress", defaultRem: 13.5, minRem: 8 },
  { id: "count", label: "Done", defaultRem: 6, minRem: 3.8 },
  { id: "estimate", label: "Estimate", defaultRem: 6.5, minRem: 4.4 },
  { id: "dates", label: "Dates", defaultRem: 14, minRem: 8.8 },
  { id: "project", label: "Project", defaultRem: 10, minRem: 7.5 },
  { id: "priority", label: "Priority", defaultRem: 5.5, minRem: 3.5 },
];

export const MIN_COL_REM = 3.5;
export const MAX_COL_REM = 40;
const LEVELS: ExpandLevel[] = [1, 2, 3, 5];

export interface RoadmapPrefs {
  level: ExpandLevel;
  /** Rows opened or closed by hand since the level was chosen. */
  toggled: Record<string, boolean>;
  hiddenCols: ColId[];
  /** Column widths in rem (what is not here uses its default). */
  widths: Partial<Record<ColId, number>>;
  kinds: TaskKind[];
  hideDone: boolean;
  onlyOpen: boolean;
  project: string;
  /** Also list the open tasks that are filed under nothing (to drag them into a story). */
  loose: boolean;
}

export const DEFAULT_ROADMAP_PREFS: RoadmapPrefs = { level: 2, toggled: {}, hiddenCols: [], widths: {}, kinds: [...KINDS], hideDone: false, onlyOpen: false, project: "", loose: false };
const KEY = "ppos.roadmap.v1";

export const clampRem = (n: unknown, fallback: number): number => (typeof n === "number" && Number.isFinite(n) ? Math.min(MAX_COL_REM, Math.max(MIN_COL_REM, n)) : fallback);

/** Anything stored (or hand-edited): only well-formed fields survive, the rest falls back to its default. */
export function parseRoadmapPrefs(raw: string | null): RoadmapPrefs {
  if (!raw) return DEFAULT_ROADMAP_PREFS;
  try {
    const o = JSON.parse(raw) as Record<string, unknown>;
    const toggled: Record<string, boolean> = {};
    if (o.toggled && typeof o.toggled === "object") for (const [k, v] of Object.entries(o.toggled as Record<string, unknown>).slice(-500)) if (typeof v === "boolean" && /^[\w-]{1,64}$/.test(k)) toggled[k] = v;
    const widths: Partial<Record<ColId, number>> = {};
    if (o.widths && typeof o.widths === "object") for (const c of COLUMNS) if (typeof (o.widths as Record<string, unknown>)[c.id] === "number") widths[c.id] = clampRem((o.widths as Record<string, unknown>)[c.id], c.defaultRem);
    const kinds = Array.isArray(o.kinds) ? KINDS.filter((k) => (o.kinds as unknown[]).includes(k)) : [...KINDS];
    return {
      level: LEVELS.includes(o.level as ExpandLevel) ? (o.level as ExpandLevel) : DEFAULT_ROADMAP_PREFS.level,
      toggled,
      hiddenCols: Array.isArray(o.hiddenCols) ? COLUMNS.map((c) => c.id).filter((id) => (o.hiddenCols as unknown[]).includes(id)) : [],
      widths,
      kinds: kinds.length ? kinds : [...KINDS],
      hideDone: o.hideDone === true,
      onlyOpen: o.onlyOpen === true,
      project: typeof o.project === "string" && /^[\w-]{0,64}$/.test(o.project) ? o.project : "",
      loose: o.loose === true,
    };
  } catch {
    return DEFAULT_ROADMAP_PREFS;
  }
}

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: RoadmapPrefs } | null = null;

function read(): RoadmapPrefs {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    if (cache) return cache.value; // storage blocked: the last value written in this page
  }
  if (cache && cache.raw === raw) return cache.value;
  cache = { raw, value: parseRoadmapPrefs(raw) };
  return cache.value;
}

export const loadRoadmapPrefs = read;

export function updateRoadmapPrefs(patch: Partial<RoadmapPrefs>) {
  const next = { ...read(), ...patch };
  let raw: string | null = JSON.stringify(next);
  try {
    localStorage.setItem(KEY, raw);
  } catch {
    raw = null; // blocked storage: the choice lasts until the page closes
  }
  cache = { raw, value: next };
  listeners.forEach((l) => l());
}

export function useRoadmapPrefs(): [RoadmapPrefs, (patch: Partial<RoadmapPrefs>) => void] {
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
    () => DEFAULT_ROADMAP_PREFS,
  );
  return [prefs, updateRoadmapPrefs];
}
