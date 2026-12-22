/** The one Scratchpad store of this page, the browser events that keep it saved, and the panel's open state. */

import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { scratchApi } from "./scratchApi";
import { ScratchStore } from "./scratchStore";

let store: ScratchStore | null = null;

/** Created on first use; starts reading the server and listening for the page being hidden, shown or reconnected. */
export function scratchStore(): ScratchStore {
  if (store) return store;
  const s = (store = new ScratchStore({ api: scratchApi }));
  void s.start();
  s.onNotice((n) =>
    toast(`Two windows edited “${n.from}”`, {
      description: "Both versions are kept: the text from this window is in a new pad.",
      duration: 12_000,
      action: { label: "Show", onClick: () => (s.select(n.copyId), scratchPanel.open()) },
    }),
  );
  const hide = () => s.flushOnHide();
  window.addEventListener("pagehide", hide);
  // text that is neither saved nor kept on this computer: the browser asks before the page is left
  window.addEventListener("beforeunload", (e) => {
    s.flushLocal();
    if (s.atRisk) {
      e.preventDefault();
      e.returnValue = "";
    }
  });
  document.addEventListener("visibilitychange", () => (document.visibilityState === "hidden" ? hide() : void s.refresh().then(() => s.flush())));
  window.addEventListener("online", () => void s.flush());
  window.addEventListener("focus", () => void s.refresh());
  window.addEventListener("storage", (e) => s.onStorage(e.key, e.newValue));
  window.setInterval(() => document.visibilityState === "visible" && void s.refresh(), 20_000);
  return s;
}

export function useScratch() {
  const s = scratchStore();
  return { store: s, snap: useSyncExternalStore(s.subscribe, s.getSnapshot) };
}

// ---------------------------------------------------------------------------- panel

let panelOpen = false;
const panelListeners = new Set<() => void>();
const setPanel = (v: boolean) => {
  if (v === panelOpen) return;
  panelOpen = v;
  panelListeners.forEach((f) => f());
};
export const scratchPanel = {
  open: () => setPanel(true),
  close: () => setPanel(false),
  toggle: () => setPanel(!panelOpen),
  get isOpen() {
    return panelOpen;
  },
};
export function useScratchPanelOpen(): boolean {
  return useSyncExternalStore(
    (fn) => (panelListeners.add(fn), () => void panelListeners.delete(fn)),
    () => panelOpen,
  );
}

// ---------------------------------------------------------------------------- the cursor of each pad

export interface Caret {
  start: number;
  end: number;
  top: number;
}
const CARET_KEY = "ppos.scratch.carets";
let carets: Record<string, Caret> | null = null;
function loadCarets(): Record<string, Caret> {
  if (carets) return carets;
  try {
    carets = JSON.parse(localStorage.getItem(CARET_KEY) ?? "{}") as Record<string, Caret>;
  } catch {
    carets = {};
  }
  return carets;
}
export const getCaret = (id: string): Caret | undefined => loadCarets()[id];
export function saveCaret(id: string, c: Caret) {
  const all = loadCarets();
  all[id] = c;
  try {
    localStorage.setItem(CARET_KEY, JSON.stringify(all));
  } catch {
    /* the cursor place is a convenience */
  }
}
