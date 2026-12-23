/**
 * Putting text that changed elsewhere into a field a person may be in.
 *
 * - While a composition is open (a dead key such as ´ then e, an input method) the text is left alone: replacing
 *   it would end the composition and the letter being written would be gone. `afterComposition` waits it out.
 * - A focused caret stays beside the text it was beside, so the next keys do not land in the middle of other words.
 */
import type { Node as PMNode } from "@tiptap/pm/model";

/** Where the composition that is open now is being written. */
let composing: EventTarget | null = null;
if (typeof document !== "undefined") {
  document.addEventListener("compositionstart", (e) => (composing = e.target), true);
  document.addEventListener("compositionend", () => (composing = null), true);
}

/** True when a composition is open: `then` is called once it is over and its last letters have been read. */
export function afterComposition(then: () => void): boolean {
  const at = composing as Node | null;
  if (!at) return false;
  if (!at.isConnected) {
    composing = null; // the field went away in the middle of it: no end will come
    return false;
  }
  // Over: at compositionend or when the field loses the focus. A field taken off the page may say neither.
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    clearInterval(watch);
    at.removeEventListener("compositionend", end);
    at.removeEventListener("focusout", end);
    if (composing === at) composing = null;
    // a moment later: the editor reads the composed text after compositionend, and it must be queued for saving first
    setTimeout(then, 80);
  };
  const watch = setInterval(() => !at.isConnected && end(), 300);
  at.addEventListener("compositionend", end);
  at.addEventListener("focusout", end);
  return true;
}

/** Where a position in `old` is in `next`: before the changed stretch it stays, after it it moves along. */
function mapped(pos: number, start: number, oldEnd: number, newEnd: number): number {
  if (pos <= start) return pos;
  if (pos >= oldEnd) return pos + newEnd - oldEnd;
  return Math.min(pos, newEnd);
}

export function moveCaret(old: string, next: string, pos: number): number {
  let a = 0;
  while (a < old.length && a < next.length && old[a] === next[a]) a++;
  let z = 0;
  while (z < old.length - a && z < next.length - a && old[old.length - 1 - z] === next[next.length - 1 - z]) z++;
  return mapped(pos, a, old.length - z, next.length - z);
}

/** A controlled input or textarea that is about to get `next`: set it now and put the caret back beside its words. */
export function replaceFocusedText(el: Element | null, old: string, next: string): void {
  if (!(el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) || el !== document.activeElement || el.value !== old || old === next) return;
  const [from, to] = [el.selectionStart, el.selectionEnd];
  if (from === null || to === null) return; // a number, date or e-mail field has no caret to move (and throws if asked)
  el.value = next; // React finds the value it was going to set, and leaves the caret where it is put
  el.setSelectionRange(moveCaret(old, next, from), moveCaret(old, next, to));
}

/** The same for a position in the editor's document. By what changed around it, when the block found there is still the
 *  one it was in; otherwise that block is looked for (text was added both above and below it). Blocks that read the
 *  same are told apart by their order. */
export function moveDocPos(old: PMNode, next: PMNode, pos: number): number {
  const at = Math.min(pos, old.content.size);
  const a = old.content.findDiffStart(next.content);
  const end = old.content.findDiffEnd(next.content);
  if (a === null || !end) return Math.min(at, next.content.size);
  const overlap = Math.max(0, a - Math.min(end.a, end.b)); // repeated text: the two ends may cross the start
  const [oldEnd, newEnd] = [end.a + overlap, end.b + overlap];
  const guess = mapped(at, a, oldEnd, newEnd);
  const $pos = old.resolve(at);
  const block = $pos.parent;
  if (!block.isTextblock || !block.content.size) return guess;
  const offset = $pos.parentOffset;
  const $guess = next.resolve(Math.min(guess, next.content.size));
  // outside the changed stretch the position is certain
  if ((at <= a || at >= oldEnd) && $guess.parent.eq(block) && $guess.parentOffset === offset) return guess;
  const alike = (doc: PMNode) => {
    const found: number[] = [];
    doc.descendants((node, from) => {
      if (node.isTextblock && node.eq(block)) found.push(from + 1);
    });
    return found;
  };
  const [before, now] = [alike(old), alike(next)];
  if (!now.length) return guess;
  const same = before.length === now.length ? now[before.indexOf($pos.start())] : undefined;
  return (same ?? now.reduce((x, y) => (Math.abs(y + offset - guess) < Math.abs(x + offset - guess) ? y : x))) + offset;
}
