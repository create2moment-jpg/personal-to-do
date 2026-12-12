import { useSyncExternalStore } from "react";

/** "Show on hover": the sidebar can be pinned open (docked, like Always shown) until it is unpinned. Per device. */
const KEY = "ppos.sidebar.pinned";
const listeners = new Set<() => void>();
let pinned: boolean | null = null;

function read(): boolean {
  if (pinned === null) {
    try {
      pinned = localStorage.getItem(KEY) === "1";
    } catch {
      pinned = false;
    }
  }
  return pinned;
}

export function setSidebarPinned(on: boolean) {
  pinned = on;
  try {
    localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* kept in memory only */
  }
  listeners.forEach((l) => l());
}

export const toggleSidebarPinned = () => setSidebarPinned(!read());
export const isSidebarPinned = read;

export function useSidebarPinned(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    read,
    () => false,
  );
}
