/** The stroke that is being made. It lives outside React's board state, so that a move redraws only itself and not
 *  the hundreds of strokes that are already there. */
import type { BoardItem } from "../../../lib/board";
import { type Dot, nearlyStraight, type Pen, strokeItem, touched } from "../../../lib/boardInk";

/** Held this long without moving, a nearly straight stroke becomes a straight line. */
const HOLD_MS = 600;

export interface Stroke {
  pen: Pen;
  zoom: number;
  points: Dot[];
  /** Straightened by holding: from here on only its end moves. */
  snapped: boolean;
  /** Shift is down. */
  straight: boolean;
  last: Dot;
  /** What the eraser has touched. */
  erased: Set<string>;
}

let now: Stroke | null = null;
let version = 0;
let timer: ReturnType<typeof setTimeout> | undefined;
const listeners = new Set<() => void>();
const tell = () => {
  version++;
  listeners.forEach((f) => f());
};
export const subscribeStroke = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));
export const strokeVersion = () => version;
export const currentStroke = () => now;
export const isErasing = (id: string) => !!now?.erased.has(id);

/** The points as they are shown and kept: a straight line is its two ends. */
export const shownPoints = (s: Stroke): Dot[] => (s.snapped || s.straight ? [s.points[0]!, s.last] : s.points);

/** A pen's pressure; a mouse and a finger report a made-up one. */
const dot = (p: { x: number; y: number }, e: { pointerType: string; pressure: number }): Dot => ({ x: p.x, y: p.y, ...(e.pointerType === "pen" && e.pressure > 0 && { p: e.pressure }) });

type Ptr = Pick<PointerEvent, "clientX" | "clientY" | "pointerType" | "pressure" | "shiftKey">;
export function beginStroke(using: Pen, zoom: number, at: { x: number; y: number }, e: Ptr, items: BoardItem[]): void {
  clearTimeout(timer);
  const first = dot(at, e);
  now = { pen: using, zoom, points: [first], snapped: false, straight: false, last: first, erased: new Set() };
  if (using.kind === "eraser") for (const id of touched(items, first, first, 8 / zoom)) now.erased.add(id);
  tell();
}

export function moveStroke(e: Ptr & { nativeEvent?: PointerEvent }, toWorld: (x: number, y: number) => { x: number; y: number }, items: BoardItem[]): void {
  const s = now;
  if (!s) return;
  const all = e.nativeEvent?.getCoalescedEvents?.() ?? [];
  let moved = false;
  for (const one of all.length ? all : [e]) {
    const p = dot(toWorld(one.clientX, one.clientY), one);
    const far = Math.hypot(p.x - s.last.x, p.y - s.last.y) * s.zoom;
    if (far < 2) continue;
    moved = true;
    if (s.pen.kind === "eraser") for (const id of touched(items, s.last, p, 8 / s.zoom)) s.erased.add(id);
    else if (!s.snapped) s.points.push(p);
    s.last = p;
  }
  if (s.straight !== e.shiftKey) moved = true;
  s.straight = e.shiftKey && s.pen.kind !== "eraser";
  if (!moved) return;
  clearTimeout(timer);
  if (s.pen.kind !== "eraser" && !s.snapped)
    timer = setTimeout(() => {
      if (now !== s || !nearlyStraight(s.points, s.zoom)) return;
      s.snapped = true;
      tell();
    }, HOLD_MS);
  tell();
}

/** The pointer is up: what is new on the board, or what has to go. */
export function endStroke(z: number): { made: BoardItem | null; erased: Set<string> } {
  clearTimeout(timer);
  const s = now;
  now = null;
  tell();
  if (!s) return { made: null, erased: new Set() };
  return { made: s.pen.kind === "eraser" ? null : strokeItem(shownPoints(s), s.pen, s.zoom, z), erased: s.erased };
}
export function dropStroke(): void {
  clearTimeout(timer);
  now = null;
  tell();
}
