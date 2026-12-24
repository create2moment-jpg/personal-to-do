import { useEffect, useState } from "react";
import { keysOf } from "./keymap";
import { type Press, stepsOf } from "./keys";

/** App zoom: the steps offered (percent). The root font size is scaled by this, and the UI is rem-based. */
export const ZOOM_STEPS = [80, 90, 100, 110, 125, 150] as const;
export const DEFAULT_ZOOM = 100;
const KEY = "ppos.zoom";

/** The nearest allowed step to any number (NaN, strings and out-of-range values included). */
export function clampZoom(value: unknown): number {
  const n = typeof value === "number" ? value : Number.parseFloat(String(value));
  if (!Number.isFinite(n)) return DEFAULT_ZOOM;
  return ZOOM_STEPS.reduce((best, s) => (Math.abs(s - n) < Math.abs(best - n) ? s : best), ZOOM_STEPS[0] as number);
}

/** One step up (+1) or down (-1) from a zoom, stopping at the ends. */
export function stepZoom(current: number, dir: 1 | -1): number {
  const i = ZOOM_STEPS.indexOf(clampZoom(current) as (typeof ZOOM_STEPS)[number]);
  return ZOOM_STEPS[Math.min(ZOOM_STEPS.length - 1, Math.max(0, i + dir))]!;
}

/** Remembered per device (a 4K screen and a laptop want different values), never synced. */
export function loadZoom(): number {
  try {
    const raw = localStorage.getItem(KEY);
    return raw === null ? DEFAULT_ZOOM : clampZoom(raw);
  } catch {
    return DEFAULT_ZOOM;
  }
}

const listeners = new Set<(z: number) => void>();

export function applyZoom(percent: number) {
  const z = clampZoom(percent);
  const root = document.documentElement;
  root.style.setProperty("--app-zoom", String(z / 100));
  root.dataset.zoom = String(z);
}

export function setZoom(percent: number) {
  const z = clampZoom(percent);
  try {
    localStorage.setItem(KEY, String(z));
  } catch {
    /* storage unavailable: still applies for this session */
  }
  applyZoom(z);
  listeners.forEach((l) => l(z));
}

export function useZoom(): [number, (percent: number) => void] {
  const [value, setValue] = useState(loadZoom);
  useEffect(() => {
    listeners.add(setValue);
    return () => void listeners.delete(setValue);
  }, []);
  return [value, setZoom];
}

/** Which zoom action this press is. With the default keys (Ctrl/⌘+Alt+= - 0) the browser's own Ctrl+= is left alone. */
export function zoomShortcut(e: Press): "in" | "out" | "reset" | null {
  const now = stepsOf(e);
  return (["in", "out", "reset"] as const).find((a) => keysOf(`app.zoom-${a}`).some((k) => now.includes(k))) ?? null;
}

export function useZoomShortcuts() {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = zoomShortcut(e);
      if (!action) return;
      e.preventDefault();
      setZoom(action === "reset" ? DEFAULT_ZOOM : stepZoom(loadZoom(), action === "in" ? 1 : -1));
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
}
