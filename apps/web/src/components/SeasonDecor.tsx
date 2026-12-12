import { useEffect, useRef, useState } from "react";
import { reducedMotion } from "../lib/motion";
import { fallKind, frontCount, particles } from "../lib/seasonFx";
import { isTypingTarget } from "../lib/util";
import { activeSeason, prefersDark, useAppearance } from "../lib/theme";

// 24 bulbs in 8 groups: a group twinkles together (8 animations instead of 24), the groups are staggered
const GROUPS = Array.from({ length: 8 }, (_, g) => Array.from({ length: 3 }, (_, k) => g + k * 8));
const BULBS = 24;

/** Seasonal decorations (Settings → Decoration level): everything is purely visual, `pointer-events: none` and behind
 *  the cards (opaque panels keep the text contrast). The moving parts use transform/opacity animations only and
 *  styles/themes.css switches them off under prefers-reduced-motion. Nothing is drawn over the board canvas. */
export function SeasonDecor() {
  const [a] = useAppearance();
  const season = activeSeason(a);
  const level = a.decor;
  const festive = season === "winter-festive";
  const burst = festive && level !== "off" && a.burst;

  // a short snow burst from the checkbox when a task is completed (festive theme only, never with reduced motion)
  useEffect(() => {
    if (!burst) return;
    const onClick = (e: Event) => {
      const t = e.target;
      if (!(t instanceof HTMLInputElement) || !t.classList.contains("check") || !t.checked) return;
      if (reducedMotion()) return;
      const r = t.getBoundingClientRect();
      snowBurst(r.left + r.width / 2, r.top + r.height / 2);
    };
    document.addEventListener("click", onClick, true);
    return () => document.removeEventListener("click", onClick, true);
  }, [burst]);

  const dark = prefersDark(a);
  const kind = season ? fallKind(season, dark) : null;
  const front = kind === "snow" && level === "full" && a.snowFront;
  const layer = useRef<HTMLDivElement>(null);
  const count = useFrontCount(front);
  useSnowPause(layer, front);
  if (!season || level === "off") return null;
  const winter = season === "winter" || festive;
  return (
    <div className="season-decor" aria-hidden="true" data-testid="season-decor" data-level={level}>
      <div className="season-ambient" />
      {winter && dark && <div className="season-aurora" />}
      {kind && (
        <div className={front ? "season-fall front" : "season-fall"} data-kind={kind} ref={layer}>
          {particles(kind, level, front ? { front: true, count } : {}).map((p, i) => (
            <i
              key={i}
              className={`d${p.layer}`}
              data-h={p.hue}
              style={{
                left: `${p.left}%`,
                top: kind === "firefly" ? `${p.top}%` : undefined,
                width: `${p.size / 14}rem`, // rem: grows with the display size and the zoom, so flakes stay visible on a 4K screen
                height: `${(kind === "leaf" || kind === "petal" ? p.size * 0.8 : p.size) / 14}rem`,
                animationDuration: `${p.dur}s`,
                animationDelay: `${p.delay}s`,
                ["--drift" as string]: `${p.drift}px`,
                ["--sa" as string]: Math.max(1, Math.round(p.dur * 30 * 0.08)),
                ["--sb" as string]: Math.max(1, Math.round(p.dur * 30 * 0.42)),
                ["--spin" as string]: `${p.spin}deg`,
              }}
            />
          ))}
        </div>
      )}
      {winter && <div className="season-cap" />}
      {festive && (
        <>
          <div className="season-lights">
            {GROUPS.map((g, gi) => (
              <span key={gi} style={{ animationDelay: `${(gi * 0.37) % 2.6}s` }}>
                {g.map((i) => (
                  <b key={i} data-c={i % 4} style={{ left: `${((i + 0.5) * 100) / BULBS}%`, top: `${0.42 + 0.12 * Math.sin(i * 1.7)}rem` }} />
                ))}
              </span>
            ))}
          </div>
          <div className="season-tree" />
        </>
      )}
    </div>
  );
}

/** Ten flakes flying out of one spot for about half a second (Web Animations: transform and opacity only). */
function snowBurst(x: number, y: number) {
  const layer = document.createElement("div");
  layer.setAttribute("aria-hidden", "true");
  Object.assign(layer.style, { position: "fixed", left: `${x}px`, top: `${y}px`, width: "0", height: "0", pointerEvents: "none", zIndex: "90" });
  for (let i = 0; i < 10; i++) {
    const f = document.createElement("i");
    const size = 4 + (i % 3) * 2;
    Object.assign(f.style, { position: "absolute", left: `${-size / 2}px`, top: `${-size / 2}px`, width: `${size}px`, height: `${size}px`, borderRadius: "50%", background: i % 3 === 0 ? "#f2c94c" : "#ffffff", boxShadow: "0 0 4px rgb(120 160 220 / 70%)" });
    const ang = (i / 10) * Math.PI * 2 + (i % 2) * 0.3;
    const dist = 26 + (i % 4) * 9;
    f.animate(
      [
        { transform: "translate(0,0) scale(0.4)", opacity: 1 },
        { transform: `translate(${Math.cos(ang) * dist}px, ${Math.sin(ang) * dist - 10}px) scale(1)`, opacity: 1, offset: 0.55 },
        { transform: `translate(${Math.cos(ang) * dist * 1.2}px, ${Math.sin(ang) * dist + 14}px) scale(0.6)`, opacity: 0 },
      ],
      { duration: 560, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)", fill: "forwards" },
    );
    layer.appendChild(f);
  }
  document.body.appendChild(layer);
  window.setTimeout(() => layer.remove(), 600);
}

/** The number of flakes in front of the content follows the viewport area (about 45 at 1440x900, at most 70). */
function useFrontCount(front: boolean): number {
  const [n, setN] = useState(() => frontCount(window.innerWidth, window.innerHeight));
  useEffect(() => {
    if (!front) return;
    let t = 0;
    const onResize = () => {
      window.clearTimeout(t);
      t = window.setTimeout(() => setN(frontCount(window.innerWidth, window.innerHeight)), 250);
    };
    window.addEventListener("resize", onResize);
    return () => {
      window.removeEventListener("resize", onResize);
      window.clearTimeout(t);
    };
  }, [front]);
  return n;
}

/** The snow in front of the content gets out of the way (data-snow-paused: it fades out, it never freezes over text) while a
 *  text field or editor is focused (it comes back about a second after the field loses focus), while something is dragged,
 *  and while the tab is hidden. */
function useSnowPause(layer: React.RefObject<HTMLDivElement>, front: boolean) {
  const reasons = useRef(new Set<string>());
  useEffect(() => {
    if (!front) return;
    const apply = () => layer.current?.toggleAttribute("data-snow-paused", reasons.current.size > 0);
    const on = (r: string) => { reasons.current.add(r); apply(); };
    const off = (r: string) => { reasons.current.delete(r); apply(); };
    let typingTimer = 0;
    let down: { x: number; y: number; draggable: boolean } | null = null;
    const onFocusIn = (e: FocusEvent) => {
      if (!isTypingTarget(e.target)) return;
      window.clearTimeout(typingTimer);
      on("typing");
    };
    const onFocusOut = () => {
      window.clearTimeout(typingTimer);
      typingTimer = window.setTimeout(() => { if (!isTypingTarget(document.activeElement)) off("typing"); }, 1000);
    };
    const onVisibility = () => (document.hidden ? on("hidden") : off("hidden"));
    // native drag and drop (cards, chips) and pointer-based dragging (dnd-kit, the board): both pause it
    const onDragStart = () => on("drag");
    const onDragEnd = () => off("drag");
    const onPointerDown = (e: PointerEvent) => {
      const t = e.target instanceof Element ? e.target.closest('[draggable="true"], [aria-roledescription="draggable"]') : null;
      down = t ? { x: e.clientX, y: e.clientY, draggable: true } : null;
    };
    const onPointerMove = (e: PointerEvent) => {
      if (down && e.buttons === 1 && Math.hypot(e.clientX - down.x, e.clientY - down.y) > 6) on("drag");
    };
    const onPointerUp = () => { down = null; off("drag"); };
    document.addEventListener("focusin", onFocusIn);
    document.addEventListener("focusout", onFocusOut);
    document.addEventListener("visibilitychange", onVisibility);
    document.addEventListener("dragstart", onDragStart, true);
    document.addEventListener("dragend", onDragEnd, true);
    document.addEventListener("drop", onDragEnd, true);
    document.addEventListener("pointerdown", onPointerDown, true);
    document.addEventListener("pointermove", onPointerMove, true);
    document.addEventListener("pointerup", onPointerUp, true);
    document.addEventListener("pointercancel", onPointerUp, true);
    if (isTypingTarget(document.activeElement)) on("typing");
    if (document.hidden) on("hidden");
    return () => {
      window.clearTimeout(typingTimer);
      reasons.current.clear();
      document.removeEventListener("focusin", onFocusIn);
      document.removeEventListener("focusout", onFocusOut);
      document.removeEventListener("visibilitychange", onVisibility);
      document.removeEventListener("dragstart", onDragStart, true);
      document.removeEventListener("dragend", onDragEnd, true);
      document.removeEventListener("drop", onDragEnd, true);
      document.removeEventListener("pointerdown", onPointerDown, true);
      document.removeEventListener("pointermove", onPointerMove, true);
      document.removeEventListener("pointerup", onPointerUp, true);
      document.removeEventListener("pointercancel", onPointerUp, true);
    };
  }, [front, layer]);
}
