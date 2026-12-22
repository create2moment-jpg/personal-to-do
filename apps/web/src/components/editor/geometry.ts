import type { EditorView } from "@tiptap/pm/view";
import { chunks, type Gap, isList, place, type Span, type Unit } from "./blockModel";

/** Where blocks are on the screen (viewport pixels). Only ever read, never written: the editor's own DOM is left alone. */

export const domAt = (view: EditorView, pos: number): HTMLElement | null => {
  const n = view.nodeDOM(pos);
  return n instanceof HTMLElement ? n : null;
};

/** The top and height of the first line of a block: the handle stands beside it. */
export function firstLine(el: HTMLElement): { top: number; height: number } {
  const box = el.getBoundingClientRect();
  if (el.matches("table, img, hr, figure, .raw-md")) return { top: box.top, height: Math.min(box.height, 32) };
  let inner: HTMLElement = el;
  while (inner.matches("ul, ol, li, blockquote, li > div") && inner.querySelector(":scope > :is(p, li, div, h1, h2, h3, h4, h5, h6, pre)")) inner = inner.querySelector<HTMLElement>(":scope > :is(p, li, div, h1, h2, h3, h4, h5, h6, pre)")!;
  const style = getComputedStyle(inner);
  const px = (v: string) => parseFloat(v) || 0;
  return { top: inner.getBoundingClientRect().top + px(style.paddingTop) + px(style.borderTopWidth), height: px(style.lineHeight) || px(style.fontSize) * 1.6 || 24 };
}

/** The rectangle around everything a unit covers. */
export function boxOf(view: EditorView, unit: Span): { top: number; bottom: number; left: number; right: number } | null {
  let box: { top: number; bottom: number; left: number; right: number } | null = null;
  const { doc } = view.state;
  for (let pos = unit.from; pos < unit.to; ) {
    const node = doc.nodeAt(pos);
    if (!node) break;
    const r = domAt(view, pos)?.getBoundingClientRect();
    if (r && r.height) box = box ? { top: Math.min(box.top, r.top), bottom: Math.max(box.bottom, r.bottom), left: Math.min(box.left, r.left), right: Math.max(box.right, r.right) } : { top: r.top, bottom: r.bottom, left: r.left, right: r.right };
    pos += node.nodeSize;
  }
  return box;
}

/** The visible block at a height on the screen (blocks are in order, so a few measurements are enough even in a long note). */
function chunkAtY(view: EditorView, list: Span[], y: number): number {
  let lo = 0;
  let hi = list.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    const top = domAt(view, list[mid]!.from)?.getBoundingClientRect().top;
    if (top !== undefined && top <= y) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

/** The block or list item the pointer is level with. */
export function unitAtY(view: EditorView, y: number, hidden: readonly Span[] = []): Unit | null {
  const list = chunks(view.state.doc, hidden);
  if (!list.length) return null;
  const c = list[chunkAtY(view, list, y)]!;
  let unit: Unit = { kind: "block", ...c };
  let pos = c.from;
  let node = view.state.doc.nodeAt(pos);
  while (node && isList(node)) {
    let hit: { pos: number; dom: HTMLElement } | null = null;
    let at = pos + 1;
    node.forEach((item) => {
      const dom = domAt(view, at);
      if (dom && (!hit || dom.getBoundingClientRect().top <= y)) hit = { pos: at, dom };
      at += item.nodeSize;
    });
    if (!hit) break;
    const found: { pos: number; dom: HTMLElement } = hit;
    const item = view.state.doc.nodeAt(found.pos)!;
    unit = { kind: "item", from: found.pos, to: found.pos + item.nodeSize };
    // a sub-list at this height?
    node = null;
    let inner = found.pos + 1;
    item.forEach((child) => {
      const r = isList(child) ? domAt(view, inner)?.getBoundingClientRect() : null;
      if (r && r.top <= y && r.bottom >= y) {
        node = child;
        pos = inner;
      }
      inner += child.nodeSize;
    });
  }
  return unit;
}

export interface DropPlace {
  gap: Gap;
  /** Where the line is drawn. */
  y: number;
  left: number;
  right: number;
}

/** Where a dragged unit would land with the pointer at this height, or null when it would stay where it is. */
export function dropAt(view: EditorView, unit: Unit, y: number, hidden: readonly Span[] = []): DropPlace | null {
  const { state } = view;
  const list = chunks(state.doc, hidden);
  if (!list.length) return null;
  const i = chunkAtY(view, list, y);
  const c = list[i]!;
  const area = view.dom.getBoundingClientRect();
  const top = (n: number) => domAt(view, list[n]!.from)?.getBoundingClientRect().top;
  let found: DropPlace | null = null;
  const node = state.doc.nodeAt(c.from)!;
  const box = domAt(view, c.from)?.getBoundingClientRect();
  if (unit.kind === "item" && node.type === state.doc.resolve(unit.from).parent.type && box && y >= box.top - 4 && y <= box.bottom + 4) found = itemGap(view, c.from, y, area.right);
  if (!found) {
    const start = top(i) ?? area.top;
    const next = i + 1 < list.length ? top(i + 1) : undefined;
    const end = next ?? boxOf(view, c)?.bottom ?? start;
    const before = y < (start + end) / 2;
    const prev = i > 0 ? boxOf(view, list[i - 1]!)?.bottom : undefined;
    // the line goes in the middle of the space between two blocks
    const line = before ? (prev !== undefined && start > prev ? (start + prev) / 2 : start - 4) : next !== undefined ? next - Math.min(6, Math.max(2, (next - (boxOf(view, c)?.bottom ?? next)) / 2)) : end + 4;
    found = { gap: { kind: "block", pos: before ? c.from : c.to }, y: line, left: area.left, right: area.right };
  }
  return place(state, unit, found.gap) ? found : null;
}

function itemGap(view: EditorView, listPos: number, y: number, right: number): DropPlace | null {
  const list = view.state.doc.nodeAt(listPos)!;
  let at = listPos + 1;
  let last: DropPlace | null = null;
  for (let i = 0; i < list.childCount; i++) {
    const item = list.child(i);
    const dom = domAt(view, at);
    const r = dom?.getBoundingClientRect();
    if (dom && r) {
      let sub: { pos: number; box: DOMRect } | null = null;
      let inner = at + 1;
      item.forEach((child) => {
        const b = child.type === list.type ? domAt(view, inner)?.getBoundingClientRect() : null;
        if (b) sub = { pos: inner, box: b };
        inner += child.nodeSize;
      });
      const nested = sub as { pos: number; box: DOMRect } | null;
      if (nested && y >= nested.box.top && y <= nested.box.bottom) return itemGap(view, nested.pos, y, right);
      const ownBottom = nested ? nested.box.top : r.bottom;
      if (y < (r.top + ownBottom) / 2) return { gap: { kind: "item", pos: at }, y: r.top - 1, left: r.left, right };
      if (y <= ownBottom && nested) return { gap: { kind: "item", pos: nested.pos + 1 }, y: nested.box.top, left: nested.box.left, right };
      last = { gap: { kind: "item", pos: at + item.nodeSize }, y: r.bottom + 1, left: r.left, right };
      if (y <= r.bottom) return last;
    }
    at += item.nodeSize;
  }
  return last;
}

/** The element that scrolls the note. */
export function scrollerOf(el: HTMLElement): HTMLElement {
  for (let p = el.parentElement; p; p = p.parentElement) if (/(auto|scroll)/.test(getComputedStyle(p).overflowY) && p.scrollHeight > p.clientHeight) return p;
  return document.documentElement;
}
