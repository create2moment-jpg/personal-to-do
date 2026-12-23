/**
 * Share view: a window (or, when pop-ups are blocked, this tab) that holds one board and nothing else, to show to other people.
 * The page is told so by its address (`?share=<board>`), and the tab keeps saying so (sessionStorage), so that Back, a reload or a
 * typed address cannot bring the rest of the app up in it. It guards against looking, not against someone at the keyboard.
 */
import { closeSmallWindow } from "./smallWindow";
import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "./api";
import type { CardRef } from "./board";
import { clockTime, isoDay } from "./util";

const PARAM = "share";
const KEY = "ppos.share.v1";
const BLUR_KEY = "ppos.share.blur";

export interface ShareTarget {
  board: string;
  /** Set when this tab itself became the view (pop-ups blocked): the address to go back to. */
  back?: string;
}

function stored(): ShareTarget | null {
  try {
    const v = JSON.parse(sessionStorage.getItem(KEY) ?? "null") as Partial<ShareTarget> | null;
    return v && typeof v.board === "string" ? { board: v.board, ...(typeof v.back === "string" ? { back: v.back } : {}) } : null;
  } catch {
    return null;
  }
}
function keep(t: ShareTarget | null): boolean {
  try {
    if (t) sessionStorage.setItem(KEY, JSON.stringify(t));
    else sessionStorage.removeItem(KEY);
    return true;
  } catch {
    return false;
  }
}

/** Whether this tab is (still) a share view, and of which board. */
export function readShare(): ShareTarget | null {
  if (typeof window === "undefined") return null;
  const board = new URLSearchParams(window.location.search).get(PARAM);
  const was = stored();
  if (!board || !/^[\w-]{1,80}$/.test(board)) return was;
  // a window opened for this view starts with a copy of its opener's storage: the address is what counts
  const target: ShareTarget = was?.board === board ? was : { board };
  keep(target);
  return target;
}

/** Fixed for the life of the page: the app and the share view are never both in one. */
export const SHARE = readShare();
export const inShareView = SHARE !== null;

/** What the open board has to send before another window reads it (set by the board on screen). */
let settleBoard: (() => Promise<unknown>) | null = null;
export function offerSettle(fn: () => Promise<unknown>): () => void {
  settleBoard = fn;
  return () => void (settleBoard === fn && (settleBoard = null));
}

/** Send what the open board still holds. */
export const settleOpenBoard = () => settleBoard?.();

const address = (board: string) => `${window.location.pathname}?${PARAM}=${encodeURIComponent(board)}`;

/** Show a board (null: a new empty one) on its own. Call it straight from the click or key press, or the window is blocked. */
export async function openShare(board: string | null): Promise<void> {
  closeSmallWindow(); // a window that stays on top would show the pad over what is being shown
  const win = window.open("", "ppos-share", "popup,width=1280,height=800");
  try {
    let id = board;
    if (id) await settleBoard?.();
    else id = (await api.createBoard({ title: `Sketch ${isoDay()} ${clockTime(new Date())}` })).id;
    if (win && !win.closed) {
      win.opener = null;
      win.location.href = new URL(address(id), window.location.href).href;
      win.focus();
    } else if (keep({ board: id, back: window.location.href })) window.location.replace(address(id));
    else toast.error("The share view could not be opened", { description: "Allow pop-ups for this page and try again." });
  } catch (e) {
    win?.close();
    toast.error("The share view could not be opened", { description: (e as Error).message });
  }
}

/** Leave the view in a tab that became it: the whole app again, where it was. */
export function endShare(): void {
  const back = SHARE?.back ?? window.location.pathname;
  keep(null);
  // (not location.replace: where only the part after # differs, that would not load the app again)
  window.history.replaceState(null, "", back);
  window.location.reload();
}

export const sayElsewhere = (what: string) => void toast(`${what} in your main window`, { id: "share-elsewhere", duration: 3000 });

/* ---- blurred cards */

const listeners = new Set<() => void>();
const blurred = () => {
  try {
    return localStorage.getItem(BLUR_KEY) === "1";
  } catch {
    return false;
  }
};
export function setBlurCards(on: boolean) {
  try {
    localStorage.setItem(BLUR_KEY, on ? "1" : "0");
  } catch {
    /* not remembered */
  }
  listeners.forEach((l) => l());
}
export const useBlurCards = (): boolean => useSyncExternalStore((l) => (listeners.add(l), () => void listeners.delete(l)), blurred, blurred);

/**
 * Task and note cards with their words taken out (not merely painted over): what is not in the page cannot be read from a tooltip,
 * a screen reader, a small slide picture or a copied picture.
 */
export function maskCards(refs: Record<string, CardRef>): Record<string, CardRef> {
  return Object.fromEntries(Object.entries(refs).map(([k, r]) => [k, { ...r, title: "Hidden card", excerpt: "" }]));
}
