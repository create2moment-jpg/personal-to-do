import { useRef } from "react";
import { DEFAULT_DAY_WEIGHTS, resizeDayPair, weekdayIndex } from "../lib/weekModel";
import { dayName } from "./WeekColumn";

/**
 * The drag handle on the border between two neighbouring days (both layouts). Drag, or use the arrow keys, to trade width
 * between the two; double-click puts them back to their automatic share. `els` finds the two day elements to measure.
 */
export function DayHandle({ left, right, weights, setWeights, els, className, style }: { left: string; right: string; weights: number[]; setWeights: (w: number[]) => void; els: () => [HTMLElement | null, HTMLElement | null]; className?: string; style?: React.CSSProperties }) {
  const drag = useRef<{ x: number; pl: number; pr: number; w: number[] } | null>(null);
  const li = weekdayIndex(left);
  const ri = weekdayIndex(right);
  const measure = () => {
    const [a, b] = els();
    return a && b ? { pl: a.getBoundingClientRect().width, pr: b.getBoundingClientRect().width } : null;
  };
  const nudge = (dx: number) => {
    const m = measure();
    if (m) setWeights(resizeDayPair(weights, li, ri, m.pl, m.pr, dx));
  };
  return (
    <div
      role="separator"
      aria-orientation="vertical"
      tabIndex={0}
      aria-label={`Resize ${dayName(left).split(" ")[0]} and ${dayName(right).split(" ")[0]}`}
      aria-valuetext="Drag, or use the left and right arrow keys. Double-click to reset."
      className={className ? `wk-dayhandle ${className}` : "wk-dayhandle"}
      style={style}
      title="Drag to change the widths. Double-click to reset."
      onKeyDown={(e) => {
        if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
          e.preventDefault();
          nudge((e.key === "ArrowLeft" ? -1 : 1) * 32);
        } else if (e.key === "Enter" || e.key === "Home") {
          e.preventDefault();
          setWeights(weights.map((w, i) => (i === li || i === ri ? DEFAULT_DAY_WEIGHTS[i]! : w)));
        }
      }}
      onDoubleClick={() => setWeights(weights.map((w, i) => (i === li || i === ri ? DEFAULT_DAY_WEIGHTS[i]! : w)))}
      onPointerDown={(e) => {
        const m = measure();
        if (!m || e.button !== 0) return;
        e.preventDefault();
        e.stopPropagation();
        const el = e.currentTarget;
        el.setPointerCapture(e.pointerId);
        drag.current = { x: e.clientX, ...m, w: weights };
        el.classList.add("dragging");
        const move = (ev: PointerEvent) => {
          const d = drag.current;
          if (d) setWeights(resizeDayPair(d.w, li, ri, d.pl, d.pr, ev.clientX - d.x));
        };
        const end = () => {
          drag.current = null;
          el.classList.remove("dragging");
          el.removeEventListener("pointermove", move);
          el.removeEventListener("pointerup", end);
          el.removeEventListener("pointercancel", end);
        };
        el.addEventListener("pointermove", move);
        el.addEventListener("pointerup", end);
        el.addEventListener("pointercancel", end);
      }}
    >
      <span aria-hidden />
    </div>
  );
}
