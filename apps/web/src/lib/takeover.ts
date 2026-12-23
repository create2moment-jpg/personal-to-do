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
  // a moment later: the editor reads the composed text after compositionend, and it must be queued for saving first
  at.addEventListener("compositionend", () => setTimeout(then, 80), { once: true });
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
  const [from, to] = [el.selectionStart ?? old.length, el.selectionEnd ?? old.length];
  el.value = next; // React finds the value it was going to set, and leaves the caret where it is put
  el.setSelectionRange(moveCaret(old, next, from), moveCaret(old, next, to));
}

/** The same for a position in the editor's document. A block that is still there unchanged takes the caret with it,
 *  wherever it went (text was added above and below it); otherwise it is placed by what changed. */
export function moveDocPos(old: PMNode, next: PMNode, pos: number): number {
  const $pos = old.resolve(Math.min(pos, old.content.size));
  if ($pos.parent.isTextblock && $pos.parent.content.size) {
    const start = $pos.start();
    let best: number | null = null;
    next.descendants((node, at) => {
      if (node.isTextblock && node.eq($pos.parent) && (best === null || Math.abs(at + 1 - start) < Math.abs(best - start))) best = at + 1;
    });
    if (best !== null) return best + $pos.parentOffset;
  }
  const a = old.content.findDiffStart(next.content);
  const end = old.content.findDiffEnd(next.content);
  if (a === null || !end) return Math.min(pos, next.content.size);
  const overlap = Math.max(0, a - Math.min(end.a, end.b)); // repeated text: the two ends may cross the start
  return mapped(pos, a, end.a + overlap, end.b + overlap);
}
