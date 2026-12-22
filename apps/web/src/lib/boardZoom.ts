/** Zoom and pan of a board as plain arithmetic (no React). A view maps board coordinates to the screen: screen = world * zoom + offset. */
export interface ViewPort {
  x: number;
  y: number;
  zoom: number;
}
export const MIN_ZOOM = 0.1;
export const MAX_ZOOM = 4;
/** One notch of a mouse wheel. */
export const NOTCH = 1.1;

export const limitZoom = (z: number) => Math.max(MIN_ZOOM, Math.min(MAX_ZOOM, z));

/** The view at another zoom, with the board point under (px, py) staying where it is. */
export function zoomAround(v: ViewPort, zoom: number, px: number, py: number): ViewPort {
  const z = limitZoom(zoom);
  return { zoom: z, x: px - ((px - v.x) / v.zoom) * z, y: py - ((py - v.y) / v.zoom) * z };
}

/** A mouse wheel turns in notches (a big jump, or counted in lines); a trackpad sends many small amounts. */
export const isNotch = (deltaY: number, deltaMode: number) => deltaMode !== 0 || Math.abs(deltaY) >= 40;

/** How much one Ctrl+wheel event zooms. Browsers report a pinch as Ctrl+wheel with deltaY = -100 * ln(how far the fingers
 *  moved apart), so the exponent gives back exactly the size of the gesture. A wheel notch is one even step. */
export function wheelZoom(deltaY: number, deltaMode: number): { factor: number; notch: boolean } {
  if (!deltaY || !Number.isFinite(deltaY)) return { factor: 1, notch: false };
  if (isNotch(deltaY, deltaMode)) return { factor: deltaY < 0 ? NOTCH : 1 / NOTCH, notch: true };
  return { factor: Math.exp(-deltaY / 100), notch: false };
}

type Point = { x: number; y: number };
export interface Pinch {
  view: ViewPort;
  mid: Point;
  dist: number;
}
const middle = (a: Point, b: Point): Point => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
const apart = (a: Point, b: Point) => Math.max(1, Math.hypot(a.x - b.x, a.y - b.y));
/** Two fingers touch the board (points relative to its corner). */
export const startPinch = (view: ViewPort, a: Point, b: Point): Pinch => ({ view, mid: middle(a, b), dist: apart(a, b) });
/** The fingers moved: the board follows them, both in size and in place. */
export function movePinch(p: Pinch, a: Point, b: Point): ViewPort {
  const m = middle(a, b);
  const v = zoomAround(p.view, p.view.zoom * (apart(a, b) / p.dist), p.mid.x, p.mid.y);
  return { zoom: v.zoom, x: v.x + m.x - p.mid.x, y: v.y + m.y - p.mid.y };
}

/** The view part of the way (0 to 1) from `from` to another zoom: even steps to the eye, quick at first. */
export function easeZoom(from: ViewPort, zoom: number, px: number, py: number, t: number): ViewPort {
  const k = 1 - (1 - Math.max(0, Math.min(1, t))) ** 3;
  return k >= 1 ? zoomAround(from, zoom, px, py) : zoomAround(from, from.zoom * (limitZoom(zoom) / from.zoom) ** k, px, py);
}
