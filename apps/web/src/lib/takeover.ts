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
const began = (e: Event) => (composing = e.target);
const ended = () => (composing = null);

/** Compositions are seen per document: the small window has one of its own. Returns a function that stops watching. */
export function watchCompositions(doc: Document): () => void {
  doc.addEventListener("compositionstart", began, true);
  doc.addEventListener("compositionend", ended, true);
  return () => {
    doc.removeEventListener("compositionstart", began, true);
    doc.removeEventListener("compositionend", ended, true);
  };
}
if (typeof document !== "undefined") watchCompositions(document);

/** True when a composition is open: `then` is called once it is over and its last letters have been read. */
export function afterComposition(then: () => void): boolean {
  const at = composing as Node | null;
  if (!at) return false;
  if (!at.isConnected) {
    composing = null; // the field went away in the middle of it: no end will come
    return false;
  }
  const view = at.ownerDocument?.defaultView ?? globalThis; // that window's clock: a hidden tab has slow timers
  // Over: at compositionend or when the field loses the focus. A field taken off the page may say neither.
  let over = false;
  const end = () => {
    if (over) return;
    over = true;
    view.clearInterval(watch);
    at.removeEventListener("compositionend", end);
    at.removeEventListener("focusout", end);
    if (composing === at) composing = null;
    // a moment later: the editor reads the composed text after compositionend, and it must be queued for saving first
    view.setTimeout(then, 80);
  };
  const watch = view.setInterval(() => !at.isConnected && end(), 300);
  at.addEventListener("compositionend", end);
  at.addEventListener("focusout", end);
  return true;
}

/** Resolves once no composition is open. */
export const quiet = (): Promise<void> => new Promise((done) => void (afterComposition(done) || done()));

/** Where a position in `old` is in `next`: before the changed stretch it stays, after it it moves along. */
function mapped(pos: number, start: number, oldEnd: number, newEnd: number): number {
  if (pos <= start) return pos;
  if (pos >= oldEnd) return pos + newEnd - oldEnd;
  return Math.min(pos, newEnd);
}

function spanCaret(old: string, next: string, pos: number): number {
  let a = 0;
  while (a < old.length && a < next.length && old[a] === next[a]) a++;
  let z = 0;
  while (z < old.length - a && z < next.length - a && old[old.length - 1 - z] === next[next.length - 1 - z]) z++;
  return mapped(pos, a, old.length - z, next.length - z);
}

/**
 * The caret of a text box whose text changes from `old` to `next`: beside the words it was beside. By what changed
 * around it, and, when lines were added both above and below it, by the line it was in among the lines that stayed.
 */
export function moveCaret(old: string, next: string, pos: number): number {
  if (!old) return next.length; // a box that was empty: at the end, as when it is opened
  const guess = spanCaret(old, next, pos);
  const start = old.slice(0, pos).lastIndexOf("\n") + 1;
  const [was, now] = [old.split("\n"), next.split("\n")];
  const at = sameLine(was, now, old.slice(0, start).split("\n").length - 1);
  if (at === undefined) return guess; // the line itself changed
  return now.slice(0, at).reduce((n, l) => n + l.length + 1, 0) + pos - start;
}

/** Where line `k` of `was` is in `now`, keeping the longest run of lines that stayed in their order. */
function sameLine(was: string[], now: string[], k: number): number | undefined {
  const [n, m] = [was.length, now.length];
  if (n * m > 4_000_000) return undefined; // too long to compare at every change
  const kept = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) kept[i]![j] = was[i] === now[j] ? kept[i + 1]![j + 1]! + 1 : Math.max(kept[i + 1]![j]!, kept[i]![j + 1]!);
  for (let i = 0, j = 0; i <= k && j < m; ) {
    if (was[i] === now[j]) {
      if (i === k) return j;
      i++;
      j++;
    } else if (kept[i + 1]![j]! >= kept[i]![j + 1]!) i++;
    else j++;
  }
  return undefined;
}

/** A controlled input or textarea that is about to get `next`: set it now and put the caret back beside its words. */
export function replaceFocusedText(el: Element | null, old: string, next: string): void {
  // the field may be in the small window, whose elements are of that window's kinds
  const view = el?.ownerDocument.defaultView;
  if (!el || !view || !(el instanceof view.HTMLTextAreaElement || el instanceof view.HTMLInputElement) || el !== el.ownerDocument.activeElement || el.value !== old || old === next) return;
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

/**
 * `mine` was typed on top of `base` while the text became `theirs` elsewhere (a box that waits for a composed letter
 * has not taken it yet): what was typed goes into `theirs` beside the words it was typed next to. Where both changed
 * the same stretch, the other text stays whole and the typed letters are added to it.
 */
export function typedOnto(base: string, mine: string, theirs: string): string {
  if (theirs === base) return mine;
  const ends = (x: string, y: string) => {
    let a = 0;
    while (a < x.length && a < y.length && x[a] === y[a]) a++;
    let z = 0;
    while (z < x.length - a && z < y.length - a && x[x.length - 1 - z] === y[y.length - 1 - z]) z++;
    return { from: a, oldEnd: x.length - z, newEnd: y.length - z };
  };
  const typed = ends(base, mine);
  const other = ends(base, theirs);
  const clash = typed.from < other.oldEnd && other.from < typed.oldEnd;
  // text added right where the typing replaces something (´ becomes é) goes before it: `spanCaret` would stay in front of it
  const from = !clash && other.oldEnd <= typed.from ? typed.from + theirs.length - base.length : spanCaret(base, theirs, typed.from);
  const to = clash ? from : from + (typed.oldEnd - typed.from);
  return theirs.slice(0, from) + mine.slice(typed.from, typed.newEnd) + theirs.slice(to);
}
