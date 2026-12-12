import { useEffect, useState } from "react";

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

/** Ctrl/⌘+Alt+= zooms in, Ctrl/⌘+Alt+- out, Ctrl/⌘+Alt+0 resets. The browser's own Ctrl+= is left alone. */
export function zoomShortcut(e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "code" | "getModifierState">): "in" | "out" | "reset" | null {
  if (!(e.ctrlKey || e.metaKey) || !e.altKey) return null;
  if (e.getModifierState?.("AltGraph")) return null; // AltGr is Ctrl+Alt on Windows: it types characters, not shortcuts
  if (e.code === "Equal" || e.code === "NumpadAdd") return "in";
  if (e.code === "Minus" || e.code === "NumpadSubtract") return "out";
  if (e.code === "Digit0" || e.code === "Numpad0") return "reset";
  return null;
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
