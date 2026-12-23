/**
 * The small window (B-156): the scratchpad or one note beside other programs.
 *
 * It is a window this page draws into, not a second copy of the app: the same Scratchpad store and the same note saver
 * type into it, so there is never a second writer. The price is that it closes with the page (closed or reloaded);
 * what was typed is in this browser from the keystroke on. Where the browser has a picture-in-picture window for
 * documents it stays on top of other programs; elsewhere it is an ordinary pop-up, which does not.
 */
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { allSavers } from "./noteSaver";

export type SmallTarget = { kind: "scratch" } | { kind: "note"; id: string };

export interface SmallState {
  target: SmallTarget;
  win: Window;
  /** A picture-in-picture window. False: an ordinary pop-up, which other programs can cover. */
  onTop: boolean;
}

interface DocumentPip {
  requestWindow(opts: { width?: number; height?: number }): Promise<Window>;
}

export interface Box {
  width: number;
  height: number;
  x?: number;
  y?: number;
}

const BOX_KEY = "ppos.small.box";
const DEFAULT_BOX: Box = { width: 400, height: 440 };

export function readBox(raw: string | null): Box {
  try {
    const b = JSON.parse(raw ?? "") as Partial<Box>;
    const size = (n: unknown, d: number) => (typeof n === "number" && n >= 200 && n <= 2000 ? Math.round(n) : d);
    const place = (n: unknown) => (typeof n === "number" && Number.isFinite(n) ? Math.round(n) : undefined);
    return { width: size(b.width, DEFAULT_BOX.width), height: size(b.height, DEFAULT_BOX.height), x: place(b.x), y: place(b.y) };
  } catch {
    return DEFAULT_BOX;
  }
}

const loadBox = (): Box => {
  try {
    return readBox(localStorage.getItem(BOX_KEY));
  } catch {
    return DEFAULT_BOX;
  }
};

let state: SmallState | null = null;
let opening: SmallTarget | null = null;
const listeners = new Set<() => void>();
const set = (s: SmallState | null) => {
  state = s;
  listeners.forEach((f) => f());
};
const subscribe = (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn));

export const useSmallWindow = () => useSyncExternalStore(subscribe, () => state);
export const sameTarget = (a: SmallTarget, b: SmallTarget) => a.kind === b.kind && (a.kind !== "note" || a.id === (b as { id: string }).id);
/** Is this note's text being written in the small window? */
export const inSmallWindow = (noteId: string) => state?.target.kind === "note" && state.target.id === noteId;

/** Stylesheets and the theme: the new document starts empty. Returns a function that stops following the theme. */
function dress(win: Window): () => void {
  const doc = win.document;
  for (const el of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
    const copy = doc.importNode(el, true) as HTMLElement;
    if (el instanceof HTMLLinkElement) (copy as HTMLLinkElement).href = el.href;
    doc.head.appendChild(copy);
  }
  const theme = () => {
    for (const a of Array.from(document.documentElement.attributes)) doc.documentElement.setAttribute(a.name, a.value);
  };
  theme();
  const watch = new MutationObserver(theme);
  watch.observe(document.documentElement, { attributes: true });
  doc.title = "Small window · Personal OS";
  doc.body.className = "small-body";
  return () => watch.disconnect();
}

function attach(win: Window, target: SmallTarget, onTop: boolean) {
  const undress = dress(win);
  const remember = () => {
    if (!win.innerWidth || !win.innerHeight) return;
    try {
      localStorage.setItem(BOX_KEY, JSON.stringify({ width: win.innerWidth, height: win.innerHeight, x: win.screenX, y: win.screenY }));
    } catch {
      /* the size is a convenience */
    }
  };
  // the page goes: a pop-up would stay behind with a dead text box, and typing into it would be lost
  const leave = () => win.close();
  window.addEventListener("pagehide", leave);
  let done = false;
  const gone = () => {
    if (done) return;
    done = true;
    window.clearInterval(watch);
    window.removeEventListener("pagehide", leave);
    undress();
    if (state?.win === win) set(null);
  };
  win.addEventListener("resize", remember);
  win.addEventListener("pagehide", () => (remember(), gone()));
  const watch = window.setInterval(() => win.closed && gone(), 1000);
  set({ target, win, onTop });
}

/** Open (or bring up) the small window. Call it straight from a click or a key press: browsers refuse it later. */
export function openSmallWindow(target: SmallTarget): void {
  // the app asks what to do with such a note; in the small window the question would be lost from sight
  if (target.kind === "note") {
    const saver = allSavers().find((s) => s.noteId === target.id);
    if (saver?.state === "conflict" || saver?.state === "deleted")
      return void toast.error("Not opened in the small window", {
        description: saver.state === "conflict" ? "This note was changed somewhere else and what you typed is not saved. Choose what to keep in the app first." : "This note was deleted somewhere else and what you typed is not saved. Deal with that in the app first.",
      });
  }
  if (state && !state.win.closed) {
    set({ ...state, target });
    state.win.focus();
    return;
  }
  if (opening) {
    opening = target;
    return;
  }
  const box = loadBox();
  const pip = (window as unknown as { documentPictureInPicture?: DocumentPip }).documentPictureInPicture;
  if (pip) {
    opening = target;
    pip
      .requestWindow({ width: box.width, height: box.height })
      .then((win) => attach(win, opening ?? target, true))
      .catch(() => toast.error("The small window could not be opened", { description: "The browser refused it. Try the button again." }))
      .finally(() => (opening = null));
    return;
  }
  const place = box.x !== undefined && box.y !== undefined ? `,left=${box.x},top=${box.y}` : "";
  const win = window.open("", "ppos-small", `popup,width=${box.width},height=${box.height}${place}`);
  if (!win) return void toast.error("The browser blocked the small window", { description: "Allow pop-ups for this page, then try again." });
  win.document.head.replaceChildren();
  win.document.body.replaceChildren();
  attach(win, target, false);
}

export function closeSmallWindow(): void {
  const win = state?.win;
  if (!win) return;
  set(null);
  win.close();
}

/** The key: the same thing again closes it. */
export function toggleSmallWindow(target: SmallTarget): void {
  if (state && !state.win.closed && sameTarget(state.target, target)) closeSmallWindow();
  else openSmallWindow(target);
}

/** What "the small window" means on this address: the open note, else the scratchpad. */
export function targetHere(hash: string): SmallTarget {
  const note = /^#\/notes\/([0-9a-f-]{20,})/i.exec(hash)?.[1];
  return note ? { kind: "note", id: note } : { kind: "scratch" };
}
