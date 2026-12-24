import { toast } from "sonner";
import { useEffect, useMemo, useState } from "react";
import { api } from "./api";
import { DEFAULT_MISC, loadMisc, MISC_EVENT, type MiscPrefs, setMisc } from "./miscPrefs";
import { DEFAULT_NAV_PREFS, loadNavPrefs, type NavPrefs, setNavPrefs, useNavPrefs } from "./navPrefs";
import { queryClient } from "./queries";
import { isSidebarPinned, setSidebarPinned, useSidebarPinned } from "./sidebarState";
import { type Appearance, DEFAULTS, displayBasePx, loadAppearance, setAppearance, useAppearance } from "./theme";
import type { WorkspaceSettings } from "./types";
import { DEFAULT_PREFS as WEEK_DEFAULTS, loadWeekPrefs, setFocusMode, updateWeekPrefs, useFocusMode, useWeekPrefs, type WeekPrefs } from "./weekPrefs";
import { DEFAULT_ZOOM, loadZoom, setZoom, useZoom } from "./zoom";

/**
 * Every preference Settings can change, read and written as one snapshot. That is what makes "Changed" (which settings differ
 * from their default), per-row Reset, Reset all and their Undo possible without each screen knowing about the others.
 */
export interface Snapshot {
  appearance: Appearance;
  zoom: number;
  nav: NavPrefs;
  week: WeekPrefs;
  focus: boolean;
  pinned: boolean;
  misc: MiscPrefs;
  /** Workspace settings kept on the server (null while they have not loaded). */
  server: WorkspaceSettings | null;
}

const focusNow = () => {
  try {
    return localStorage.getItem("ppos.week.focus.v1") === "1";
  } catch {
    return false;
  }
};

export function capture(): Snapshot {
  return {
    appearance: loadAppearance(),
    zoom: loadZoom(),
    nav: loadNavPrefs(),
    week: loadWeekPrefs(),
    focus: focusNow(),
    pinned: isSidebarPinned(),
    misc: loadMisc(),
    server: queryClient.getQueryData<WorkspaceSettings>(["settings"]) ?? null,
  };
}

/** The snapshot with everything at its default (the server part is the server's own defaults). */
export function defaultsSnapshot(current: Snapshot): Snapshot {
  return {
    appearance: DEFAULTS,
    zoom: DEFAULT_ZOOM,
    nav: DEFAULT_NAV_PREFS,
    week: WEEK_DEFAULTS,
    focus: false,
    pinned: false,
    misc: DEFAULT_MISC,
    server: current.server ? { ...current.server, ...SERVER_DEFAULTS } : null,
  };
}

export const SERVER_DEFAULTS = { work_start: "08:00", work_end: "17:00", workdays: [0, 1, 2, 3, 4] as number[], buffer_percent: 10, sprint_length_days: 14, default_task_minutes: 30, default_estimate_minutes: 30, estimate_step_minutes: 15, picture_text: false, speaking: false, speaking_language: "auto", speaking_engine: "auto", speaking_words: "", ask_ai: true };

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** Writes a snapshot back, touching only what differs from what is stored now. */
export function restore(s: Snapshot) {
  const now = capture();
  if (!same(now.appearance, s.appearance)) setAppearance(s.appearance);
  if (now.zoom !== s.zoom) setZoom(s.zoom);
  if (!same(now.nav, s.nav)) setNavPrefs(s.nav);
  if (!same(now.week, s.week)) updateWeekPrefs(s.week);
  if (now.focus !== s.focus) setFocusMode(s.focus);
  if (now.pinned !== s.pinned) setSidebarPinned(s.pinned);
  if (!same(now.misc, s.misc)) setMisc(s.misc);
  if (s.server && now.server) {
    const diff: Partial<WorkspaceSettings> = {};
    for (const k of Object.keys(SERVER_DEFAULTS) as (keyof typeof SERVER_DEFAULTS)[]) if (!same(now.server[k], s.server[k])) (diff as Record<string, unknown>)[k] = s.server[k];
    if (Object.keys(diff).length)
      void api
        .updateSettings(diff)
        .then((u) => {
          queryClient.setQueryData(["settings"], u);
          void queryClient.invalidateQueries();
        })
        .catch((e: Error) => toast.error(`Could not restore the workspace settings: ${e.message}`));
  }
}

/* ------------------------------------------------------------------ per-row state */

export interface RowState {
  changed: (s: Snapshot) => boolean;
  /** The snapshot with this row put back to its default. */
  reset: (s: Snapshot) => Snapshot;
  /** The current value, in words. */
  value: (s: Snapshot) => string;
  /** The default, in words. */
  def: string;
}

const human = (v: unknown): string => {
  if (typeof v === "boolean") return v ? "On" : "Off";
  const t = String(v).replace(/[_-]+/g, " ");
  return t.charAt(0).toUpperCase() + t.slice(1);
};

/** A row that is one or more fields of the Appearance preferences. */
const app = (fields: (keyof Appearance)[], fmt: (a: Appearance) => string = (a) => human(a[fields[0]!])): RowState => ({
  changed: (s) => fields.some((f) => !same(s.appearance[f], DEFAULTS[f])),
  reset: (s) => ({ ...s, appearance: { ...s.appearance, ...Object.fromEntries(fields.map((f) => [f, DEFAULTS[f]])) } }),
  value: (s) => fmt(s.appearance),
  def: fmt(DEFAULTS),
});
const week = (fields: (keyof WeekPrefs)[], fmt: (w: WeekPrefs) => string = (w) => human(w[fields[0]!])): RowState => ({
  changed: (s) => fields.some((f) => !same(s.week[f], WEEK_DEFAULTS[f])),
  reset: (s) => ({ ...s, week: { ...s.week, ...Object.fromEntries(fields.map((f) => [f, WEEK_DEFAULTS[f]])) } }),
  value: (s) => fmt(s.week),
  def: fmt(WEEK_DEFAULTS),
});
const misc = (field: keyof MiscPrefs, fmt: (v: MiscPrefs[typeof field]) => string): RowState => ({
  changed: (s) => !same(s.misc[field], DEFAULT_MISC[field]),
  reset: (s) => ({ ...s, misc: { ...s.misc, [field]: DEFAULT_MISC[field] } }),
  value: (s) => fmt(s.misc[field]),
  def: fmt(DEFAULT_MISC[field]),
});
const server = (field: keyof typeof SERVER_DEFAULTS, fmt: (v: unknown) => string = human): RowState => ({
  changed: (s) => !!s.server && !same(s.server[field], SERVER_DEFAULTS[field]),
  reset: (s) => (s.server ? { ...s, server: { ...s.server, [field]: SERVER_DEFAULTS[field] } } : s),
  value: (s) => (s.server ? fmt(s.server[field]) : "…"),
  def: fmt(SERVER_DEFAULTS[field]),
});
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const onOff = (v: unknown) => (v ? "On" : "Off");

export const ROW_STATE: Record<string, RowState> = {
  "start-view": app(["startView"]),
  theme: app(["theme"]),
  palette: app(["dark", "light", "season"], (a) => `${human(a.light)} / ${human(a.dark)}${a.season !== "off" ? `, ${human(a.season)}` : ""}`),
  accent: app(["accent", "customAccent"], (a) => (a.accent === "custom" ? `Custom ${a.customAccent}` : human(a.accent))),
  hemisphere: app(["hemisphere"]),
  decor: app(["decor"]),
  "snow-front": app(["snowFront"]),
  burst: app(["burst"]),
  display: app(["display"], (a) => `${human(a.display)}${a.display === "auto" ? ` (${displayBasePx("auto", typeof window === "undefined" ? 1920 : window.innerWidth)} px here)` : ""}`),
  zoom: { changed: (s) => s.zoom !== DEFAULT_ZOOM, reset: (s) => ({ ...s, zoom: DEFAULT_ZOOM }), value: (s) => `${s.zoom}%`, def: `${DEFAULT_ZOOM}%` },
  "font-size": app(["fontSize"], (a) => (a.fontSize ? `${a.fontSize} px` : "Follows Display size")),
  font: app(["font"]),
  radius: app(["radius"]),
  density: app(["density"]),
  motion: app(["motion"]),
  translucent: app(["translucent"]),
  celebrations: app(["celebrations"]),
  "sidebar-mode": app(["sidebar"]),
  "sidebar-width": app(["sidebarWidth"]),
  "dock-mode": app(["dock"]),
  "nav-counts": app(["navCounts"]),
  "nav-items": { changed: (s) => !same(s.nav, DEFAULT_NAV_PREFS), reset: (s) => ({ ...s, nav: DEFAULT_NAV_PREFS }), value: (s) => `${s.nav.hidden.length} hidden, ${s.nav.order.length ? "reordered" : "default order"}`, def: "All shown, default order" },
  "week-layout": week(["layout"]),
  "week-density": week(["density"]),
  "week-weekend": week(["weekend"]),
  "week-bullets": week(["bullets"], (w) => onOff(w.bullets)),
  "week-hide-done": week(["hideDone"], (w) => onOff(w.hideDone)),
  "week-rows": week(["laneRows", "doneRowFolded"], (w) => `${w.laneRows.active}:${w.laneRows.planned}:${w.laneRows.done}${w.doneRowFolded ? ", Done folded" : ""}`),
  "week-tray": week(["trayOpen", "trayRem"], (w) => (w.trayOpen ? `Open, ${w.trayRem} rem tall` : "Collapsed")),
  "week-panel": week(["panelCollapsed"], (w) => (w.panelCollapsed ? "Folded away" : "Open")),
  "week-segment": week(["segment"]),
  "week-focus": { changed: (s) => s.focus, reset: (s) => ({ ...s, focus: false }), value: (s) => onOff(s.focus), def: "Off" },
  "today-getting-started": misc("gettingStarted", (v) => (v ? "May show" : "Dismissed")),
  "board-minimap": misc("minimap", (v) => onOff(v)),
  "board-smart": misc("smart", (v) => onOff(v)),
  "book-spread": misc("spread", (v) => onOff(v)),
  "notes-beside": misc("beside", (v) => (v ? "A note is remembered" : "None")),
  "work-hours": {
    changed: (s) => !!s.server && (s.server.work_start !== SERVER_DEFAULTS.work_start || s.server.work_end !== SERVER_DEFAULTS.work_end),
    reset: (s) => (s.server ? { ...s, server: { ...s.server, work_start: SERVER_DEFAULTS.work_start, work_end: SERVER_DEFAULTS.work_end } } : s),
    value: (s) => (s.server ? `${s.server.work_start} to ${s.server.work_end}` : "…"),
    def: `${SERVER_DEFAULTS.work_start} to ${SERVER_DEFAULTS.work_end}`,
  },
  "work-days": server("workdays", (v) => (v as number[]).map((d) => DAYS[d]).join(" ")),
  "work-buffer": server("buffer_percent", (v) => `${v}%`),
  "tasks-default-estimate": server("default_estimate_minutes", (v) => (v ? `${v} min` : "None")),
  "tasks-estimate-step": server("estimate_step_minutes", (v) => `${v} min`),
  speaking: server("speaking", onOff),
  "speaking-language": server("speaking_language", (v) => (v === "de" ? "German" : v === "en" ? "English" : "Recognise it")),
  "speaking-engine": server("speaking_engine", (v) => (v === "parakeet" ? "Built-in" : v === "whisper" ? "whisper.cpp" : "Automatic")),
  "picture-text": server("picture_text", (v) => (v ? "On" : "Off")),
  "ask-ai": server("ask_ai", (v) => (v ? "On" : "Off")),
  "work-default-task": server("default_task_minutes", (v) => `${v} min`),
  "work-sprint": server("sprint_length_days", (v) => `${(v as number) / 7} weeks`),
};

/** Ids of the rows that differ from their default, in registry order. */
export function changedIds(s: Snapshot, order: readonly string[]): string[] {
  return order.filter((id) => ROW_STATE[id]?.changed(s));
}

/** Reads every store and re-renders when any of them changes. */
export function useSnapshot(): Snapshot {
  const [a] = useAppearance();
  const [zoom] = useZoom();
  const [nav] = useNavPrefs();
  const [w] = useWeekPrefs();
  const focus = useFocusMode();
  const pinned = useSidebarPinned();
  const [tick, setTick] = useState(0);
  const [srv, setSrv] = useState(() => queryClient.getQueryData<WorkspaceSettings>(["settings"]) ?? null);
  useEffect(() => {
    const f = () => setTick((n) => n + 1);
    window.addEventListener(MISC_EVENT, f);
    const unsub = queryClient.getQueryCache().subscribe(() => setSrv(queryClient.getQueryData<WorkspaceSettings>(["settings"]) ?? null));
    return () => {
      window.removeEventListener(MISC_EVENT, f);
      unsub();
    };
  }, []);
  return useMemo(
    () => ({ appearance: a, zoom, nav, week: w, focus, pinned, misc: loadMisc(), server: srv }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [a, zoom, nav, w, focus, pinned, tick, srv],
  );
}

/** Put a row back to its default and offer Undo. */
export function resetRowWithUndo(id: string, label: string, toast: (msg: string, o: { action: { label: string; onClick: () => void } }) => void) {
  const row = ROW_STATE[id];
  if (!row) return;
  const prev = capture();
  restore(row.reset(prev));
  toast(`${label} reset to ${row.def}`, { action: { label: "Undo", onClick: () => restore(prev) } });
}

/** Everything back to defaults, with Undo. Returns what was reset (0 = nothing to do). */
export function resetAllWithUndo(toast: (msg: string, o: { action: { label: string; onClick: () => void } }) => void, order: readonly string[]): number {
  const prev = capture();
  const n = changedIds(prev, order).length;
  if (!n) return 0;
  restore(defaultsSnapshot(prev));
  toast(`Reset ${n} ${n === 1 ? "setting" : "settings"} to defaults`, { action: { label: "Undo", onClick: () => restore(prev) } });
  return n;
}
