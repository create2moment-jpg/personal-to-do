import { useSyncExternalStore } from "react";

/**
 * On which pages the right panel is folded to its slim strip. A small everyday action, so it is remembered for this browser and is not
 * part of a layout: folding the panel never makes a copy of a standard layout.
 */
export const PANEL_KEY = "ppos.panel.collapsed.v1";
export type PanelCollapsed = Record<string, boolean>;

const listeners = new Set<() => void>();
let cache: { raw: string | null; value: PanelCollapsed } = { raw: null, value: {} };

export function parsePanelCollapsed(v: unknown): PanelCollapsed {
  return v && typeof v === "object" && !Array.isArray(v) ? (Object.fromEntries(Object.entries(v).filter(([k, x]) => typeof x === "boolean" && k.length <= 40)) as PanelCollapsed) : {};
}

export function loadPanelCollapsed(): PanelCollapsed {
  let raw: string | null;
  try {
    raw = localStorage.getItem(PANEL_KEY);
  } catch {
    return cache.value; // storage blocked: kept for this page only
  }
  if (raw !== cache.raw) {
    let v: unknown;
    try {
      v = raw ? JSON.parse(raw) : {};
    } catch {
      v = {};
    }
    cache = { raw, value: parsePanelCollapsed(v) };
  }
  return cache.value;
}

export function setPanelCollapsed(change: PanelCollapsed) {
  const value = { ...loadPanelCollapsed(), ...change };
  let raw: string | null = JSON.stringify(value);
  try {
    localStorage.setItem(PANEL_KEY, raw);
  } catch {
    raw = cache.raw; // full or blocked: kept for this page only
  }
  cache = { raw, value };
  listeners.forEach((l) => l());
}

export function subscribePanel(l: () => void): () => void {
  const on = (e: StorageEvent) => e.key === PANEL_KEY && l();
  listeners.add(l);
  window.addEventListener("storage", on);
  return () => {
    listeners.delete(l);
    window.removeEventListener("storage", on);
  };
}

export const usePanelCollapsed = (): PanelCollapsed => useSyncExternalStore(subscribePanel, loadPanelCollapsed, loadPanelCollapsed);
