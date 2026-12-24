/**
 * The text of a note or board was taken from under somebody's fingers (locked elsewhere, B-172): the letters still coming must
 * not run shortcuts, which open boxes and go to other screens. Heard on the window, ahead of everything: between the editor
 * and the locked panel there can be a moment of "Loading…".
 */
import { type RefObject, useEffect } from "react";
import { isTypingTarget } from "./keymap";

/** How long after the last key, or after the panel appears, somebody still counts as typing. */
const STILL_TYPING_MS = 4000;
/** How old the last key may be when the panel appears: a board notices within 8 s, and the person may have paused to think. */
const WAS_TYPING_MS = 30_000;
/** The field of a note or board last typed into, and when. */
let typed: { field: Element; at: number } | null = null;
const fresh = () => !!typed && !typed.field.isConnected && Date.now() - typed.at < STILL_TYPING_MS;

function onKey(e: KeyboardEvent) {
  if (e.key.length !== 1 || e.ctrlKey || e.metaKey || e.altKey) return;
  const at = e.target as Element;
  if (isTypingTarget(at)) return void (typed = at.closest(".doc, .board-shell") ? { field: at, at: Date.now() } : null);
  if (!fresh() || (at !== document.body && !at.matches(".locked-panel"))) return;
  if (!document.querySelector(".locked-panel, .doc.faint")) return;
  typed!.at = Date.now();
  e.preventDefault();
  e.stopImmediatePropagation();
}
if (typeof window !== "undefined") {
  window.addEventListener("keydown", onKey, true);
  window.addEventListener("pointerdown", () => (typed = null), true); // the person went somewhere else
}

/** Where the keyboard was: the panel gets it, so a screen reader says what took the text's place and Tab leads to "Unlock". */
export function useKeyboardFrom(panel: RefObject<HTMLElement | null>): void {
  useEffect(() => {
    if (!typed || typed.field.isConnected || Date.now() - typed.at > WAS_TYPING_MS || document.activeElement !== document.body) return;
    typed.at = Date.now();
    panel.current?.focus();
  }, [panel]);
}
