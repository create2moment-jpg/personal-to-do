import { type RefObject, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { clampView } from "../../lib/board";
import { easeZoom, limitZoom, type ViewPort, zoomAround } from "../../lib/boardZoom";
import { reducedMotion } from "../../lib/motion";

/** How long after the last step of a gesture the board counts as at rest. */
const REST_MS = 140;
/** How long a wheel notch, a zoom button or a zoom key takes. */
const EASE_MS = 130;

/** Paints one part of the screen for a view. `moving` is false when the view has come to rest. */
export type Painter = (v: ViewPort, moving: boolean) => void;
/** While the view moves, pictures drawn at one zoom are scaled. Beyond this ratio they are drawn afresh, so nothing gets very blurry. */
export const isStale = (drawn: number, now: number) => now / drawn > 1.6 || now / drawn < 0.65;

/** The view (position and zoom) while it moves. A gesture changes `current` many times a second; that is painted once per frame,
 *  straight onto the page, and React renders the board only when the gesture comes to rest. So the cost of a zoom step does
 *  not depend on how many items the board has. */
export class LiveView {
  current: ViewPort = { x: 120, y: 120, zoom: 1 };
  /** The size of the canvas: the view stays within the board's limits. */
  screen = { w: 800, h: 600 };
  /** Called when the view is at rest, to render the board with it. */
  rest: () => void = () => undefined;
  private painters = new Set<Painter>();
  private frame = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private ease: { from: ViewPort; zoom: number; px: number; py: number; start: number } | null = null;

  /** Paint something along with the board (the minimap's frame, the selection toolbar). */
  follow(paint: Painter): () => void {
    this.painters.add(paint);
    return () => void this.painters.delete(paint);
  }
  private clamp(v: ViewPort) {
    return clampView(v, this.screen.w, this.screen.h);
  }
  /** One step of a gesture. */
  move(v: ViewPort) {
    this.ease = null;
    this.step(v);
  }
  private step(v: ViewPort) {
    this.current = this.clamp(v);
    this.frame ||= requestAnimationFrame(this.paint);
    clearTimeout(this.timer);
    this.timer = setTimeout(this.settle, REST_MS);
  }
  private paint = (now: number) => {
    this.frame = 0;
    const e = this.ease;
    if (e) {
      const t = (now - e.start) / EASE_MS;
      if (t >= 1) this.ease = null;
      this.step(easeZoom(e.from, e.zoom, e.px, e.py, t));
      if (t >= 1) {
        cancelAnimationFrame(this.frame); // painted just below
        this.frame = 0;
      }
    }
    this.tell(true);
  };
  private tell(moving: boolean) {
    for (const p of this.painters) p(this.current, moving);
  }
  /** Zoom by a factor around a point of the canvas: a short glide (at once when reduced motion is asked for). */
  zoomBy(factor: number, px: number, py: number) {
    const zoom = limitZoom((this.ease?.zoom ?? this.current.zoom) * factor);
    if (reducedMotion()) return this.move(zoomAround(this.current, zoom, px, py));
    this.ease = { from: this.current, zoom, px, py, start: performance.now() };
    this.step(this.current);
  }
  /** Go somewhere at once (fit, bring into view). */
  jump(v: ViewPort) {
    this.stop();
    this.current = this.clamp(v);
    this.tell(false);
    this.rest();
  }
  /** Finish a glide now: a press on the board must hit what is under the pointer at this moment. */
  finish() {
    if (!this.ease) return;
    const e = this.ease;
    this.ease = null;
    this.step(zoomAround(e.from, e.zoom, e.px, e.py));
  }
  private settle = () => {
    this.finish();
    this.stop();
    this.tell(false);
    this.rest();
  };
  stop() {
    this.ease = null;
    cancelAnimationFrame(this.frame);
    this.frame = 0;
    clearTimeout(this.timer);
  }
}

/** The live view of a board, and `vp`: the view this render draws with. */
export function useLiveView() {
  const live = useMemo(() => new LiveView(), []);
  const [, render] = useState(0);
  live.rest = () => render((n) => n + 1);
  useEffect(() => () => live.stop(), [live]);
  return { liveView: live, vp: live.current };
}

/** Keep an element's style in step with the view between two renders. `style` is the function its `style` prop is made with. */
export function useFollowView<T extends HTMLElement | SVGElement>(live: LiveView, style: (v: ViewPort, moving: boolean) => Record<string, string | number>): RefObject<T> {
  const el = useRef<T>(null);
  const latest = useRef(style);
  latest.current = style;
  useLayoutEffect(
    () =>
      live.follow((v, moving) => {
        if (!el.current) return;
        for (const [k, x] of Object.entries(latest.current(v, moving))) (el.current.style as unknown as Record<string, string>)[k] = typeof x === "number" ? `${x}px` : x;
      }),
    [live],
  );
  return el;
}
