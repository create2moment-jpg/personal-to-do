/** Replacing text in a textarea the way typing does, so the browser's own Undo (Ctrl+Z) takes it back in one step. */

/** Replace [start, end) with `text` as ONE undoable edit; the new text ends up selected. Returns false if it did nothing. */
export function replaceRange(ta: HTMLTextAreaElement | HTMLInputElement, start: number, end: number, text: string): boolean {
  if (ta.value.slice(start, end) === text) return false;
  ta.focus({ preventScroll: true });
  ta.setSelectionRange(start, end);
  let done = false;
  // The browser's own edit takes seconds for thousands of lines (6 s for 2,500, 27 s for 5,000): big edits are
  // set directly, and the Scratchpad's own Undo (kept in the store) takes them back.
  if (!isBig(ta.value.slice(start, end)) && !isBig(text)) {
    try {
      done = document.execCommand("insertText", false, text);
    } catch {
      done = false;
    }
  }
  if (!done || ta.value.slice(start, start + text.length) !== text) {
    // no native edit available: still change the text (the app's own Undo toast covers it)
    ta.setRangeText(text, start, end, "end");
    ta.dispatchEvent(new Event("input", { bubbles: true }));
  }
  ta.setSelectionRange(start, start + text.length);
  return true;
}

/** More than this many lines is "big": the native single-step undo is not worth waiting for. */
export const BIG_LINES = 300;
export function isBig(text: string): boolean {
  let n = 0;
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) if (++n > BIG_LINES) return true;
  return false;
}

/** The part a clean-up tool works on: the selection, or everything when nothing is selected. */
export function targetRange(ta: HTMLTextAreaElement): { start: number; end: number; whole: boolean } {
  const { selectionStart: s, selectionEnd: e } = ta;
  return s === e ? { start: 0, end: ta.value.length, whole: true } : { start: s, end: e, whole: false };
}
