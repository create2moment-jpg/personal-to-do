import { useEffect, useRef } from "react";
import { reducedMotion } from "../../../lib/motion";

/** The presenter's pointer: a soft bright dot with a short trail, and lines drawn with the button held, which go after two
 *  seconds. It is painted on its own canvas, outside React, and nothing of it is kept or saved. */

const RED = "255, 59, 48";
const TRAIL_MS = 180;
const HOLD_MS = 1400;
const FADE_MS = 600;
/** A press that moved less than this is a click (next step), not a line. */
const TAP = 6;

type P = { x: number; y: number; t: number };
type Line = { points: P[]; up: number };

/** The dot once, to be stamped each frame: a halo, a white rim (so it shows on red and on dark), a bright middle. */
function sprite(k: number, dpr: number): HTMLCanvasElement {
  const size = 48 * k;
  const c = document.createElement("canvas");
  c.width = c.height = Math.ceil(size * dpr);
  const g = c.getContext("2d")!;
  g.scale(dpr, dpr);
  const m = size / 2;
  const halo = g.createRadialGradient(m, m, 0, m, m, m);
  halo.addColorStop(0, `rgba(${RED}, 0.55)`);
  halo.addColorStop(0.45, `rgba(${RED}, 0.26)`);
  halo.addColorStop(1, `rgba(${RED}, 0)`);
  g.fillStyle = halo;
  g.fillRect(0, 0, size, size);
  g.beginPath();
  g.arc(m, m, 7.5 * k, 0, 2 * Math.PI);
  g.fillStyle = `rgb(${RED})`;
  g.fill();
  g.lineWidth = 2 * k;
  g.strokeStyle = "rgba(255, 255, 255, 0.92)";
  g.stroke();
  return c;
}

/** A smooth path through the points. */
function path(g: CanvasRenderingContext2D, pts: P[]) {
  g.beginPath();
  g.moveTo(pts[0]!.x, pts[0]!.y);
  for (let n = 1; n < pts.length - 1; n++) g.quadraticCurveTo(pts[n]!.x, pts[n]!.y, (pts[n]!.x + pts[n + 1]!.x) / 2, (pts[n]!.y + pts[n + 1]!.y) / 2);
  g.lineTo(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y);
}

/** The trail as one shape that narrows to nothing, so it has no beads where its pieces meet. */
function comet(g: CanvasRenderingContext2D, pts: P[], width: number) {
  const tail = pts[0]!;
  const head = pts[pts.length - 1]!;
  if (Math.hypot(head.x - tail.x, head.y - tail.y) < 2) return;
  const left: [number, number][] = [];
  const right: [number, number][] = [];
  pts.forEach((p, n) => {
    const a = pts[Math.max(0, n - 1)]!;
    const b = pts[Math.min(pts.length - 1, n + 1)]!;
    const len = Math.hypot(b.x - a.x, b.y - a.y) || 1;
    const r = (width / 2) * (n / (pts.length - 1));
    const nx = (-(b.y - a.y) / len) * r;
    const ny = ((b.x - a.x) / len) * r;
    left.push([p.x + nx, p.y + ny]);
    right.push([p.x - nx, p.y - ny]);
  });
  const paint = g.createLinearGradient(tail.x, tail.y, head.x, head.y);
  paint.addColorStop(0, `rgba(${RED}, 0)`);
  paint.addColorStop(1, `rgba(${RED}, 0.6)`);
  g.fillStyle = paint;
  g.beginPath();
  [...left, ...right.reverse()].forEach(([x, y], n) => (n ? g.lineTo(x, y) : g.moveTo(x, y)));
  g.fill();
}

export function Pointer({ start, slide, onTap }: { start: { x: number; y: number } | null; slide: number; onTap: (back: boolean) => void }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const tap = useRef(onTap);
  tap.current = onTap;
  const wipe = useRef<() => void>(() => undefined);

  useEffect(() => {
    const el = ref.current!;
    const g = el.getContext("2d")!;
    const calm = reducedMotion();
    let dot: { x: number; y: number } | null = null;
    let trail: P[] = [];
    let lines: Line[] = [];
    let held: { id: number; from: P; line: Line | null } | null = null;
    let frame = 0;
    let art: HTMLCanvasElement | null = null;
    let k = 1;
    let dpr = 1;
    /** What the last frame painted on: only that is wiped (a whole large screen each frame would be slow). */
    let dirty: [number, number, number, number] | null = null;

    const local = (e: PointerEvent | { x: number; y: number }, t = performance.now()): P => {
      const r = el.getBoundingClientRect();
      const [x, y] = "clientX" in e ? [e.clientX, e.clientY] : [e.x, e.y];
      return { x: x - r.left, y: y - r.top, t };
    };
    const paint = () => {
      frame = 0;
      const now = performance.now();
      const nextDpr = window.devicePixelRatio || 1;
      const w = Math.round(el.clientWidth * nextDpr);
      const h = Math.round(el.clientHeight * nextDpr);
      if (el.width !== w || el.height !== h || nextDpr !== dpr || !art) {
        el.width = w;
        el.height = h;
        dpr = nextDpr;
        k = Math.max(1, el.clientHeight / 1080); // as large on a big screen as it looks on a small one
        art = sprite(k, dpr);
        dirty = null;
      }
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      if (dirty) g.clearRect(...dirty);
      let [x0, y0, x1, y1] = [Infinity, Infinity, -Infinity, -Infinity];
      const mark = (p: { x: number; y: number }) => {
        [x0, y0, x1, y1] = [Math.min(x0, p.x), Math.min(y0, p.y), Math.max(x1, p.x), Math.max(y1, p.y)];
      };

      const age = (l: Line) => (l.up ? now - l.up : 0);
      lines = lines.filter((l) => age(l) < HOLD_MS + FADE_MS);
      g.lineCap = g.lineJoin = "round";
      for (const l of lines) {
        g.globalAlpha = calm || age(l) < HOLD_MS ? 1 : 1 - (age(l) - HOLD_MS) / FADE_MS;
        path(g, l.points);
        g.strokeStyle = "rgba(255, 255, 255, 0.55)";
        g.lineWidth = 9 * k;
        g.stroke();
        g.strokeStyle = `rgb(${RED})`;
        g.lineWidth = 5 * k;
        g.stroke();
        l.points.forEach(mark);
      }
      g.globalAlpha = 1;
      trail = trail.filter((p) => now - p.t < TRAIL_MS);
      if (dot) {
        if (!calm && trail.length > 1 && !held?.line) {
          comet(g, trail, 11 * k);
          trail.forEach(mark);
        }
        const size = art.width / dpr;
        g.drawImage(art, dot.x - size / 2, dot.y - size / 2, size, size);
        mark(dot);
      }
      const pad = 26 * k;
      dirty = x1 >= x0 ? [x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad] : null;
      if (trail.length || lines.some((l) => l.up)) ask(); // something is still fading
    };
    const ask = () => {
      frame ||= requestAnimationFrame(paint);
    };
    wipe.current = () => {
      lines = [];
      held = null;
      ask();
    };

    const move = (e: PointerEvent) => {
      const all = e.getCoalescedEvents?.() ?? [];
      for (const one of all.length ? all : [e]) {
        const p = local(one);
        dot = p;
        trail.push(p);
        if (held && held.id === e.pointerId) {
          if (!held.line && Math.hypot(p.x - held.from.x, p.y - held.from.y) >= TAP) lines.push((held.line = { points: [held.from], up: 0 }));
          held.line?.points.push(p);
        }
      }
      ask();
    };
    const down = (e: PointerEvent) => {
      e.stopPropagation();
      if (e.button !== 0 || held) return;
      el.setPointerCapture(e.pointerId);
      const p = local(e);
      dot = p;
      held = { id: e.pointerId, from: p, line: null };
      ask();
    };
    const up = (e: PointerEvent) => {
      if (!held || held.id !== e.pointerId) return;
      if (held.line) held.line.up = performance.now();
      else if (e.type === "pointerup") tap.current(e.shiftKey);
      held = null;
      if (e.pointerType === "touch") dot = null; // a finger that left has no place any more
      ask();
    };
    const leave = () => {
      if (held) return;
      dot = null;
      trail = [];
      ask();
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerdown", down);
    el.addEventListener("pointerup", up);
    el.addEventListener("pointercancel", up);
    el.addEventListener("pointerleave", leave);
    window.addEventListener("resize", ask);
    if (start) dot = local(start); // where the mouse was when the pointer was asked for
    ask();
    return () => {
      cancelAnimationFrame(frame);
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerdown", down);
      el.removeEventListener("pointerup", up);
      el.removeEventListener("pointercancel", up);
      el.removeEventListener("pointerleave", leave);
      window.removeEventListener("resize", ask);
    };
  }, []);
  // lines belong to the slide they were drawn on
  useEffect(() => wipe.current(), [slide]);

  return <canvas ref={ref} className="b-pointer" aria-hidden onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()} />;
}
