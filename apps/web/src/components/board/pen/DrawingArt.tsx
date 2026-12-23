/** A drawing on the canvas, and the stroke that is being made. */
import { memo, useSyncExternalStore } from "react";
import type { BoardItem } from "../../../lib/board";
import { INK, MARKER_WIDTH, smoothPath, strokeArt } from "../../../lib/boardInk";
import { cx } from "../../../lib/util";
import { currentStroke, isErasing, shownPoints, strokeVersion, subscribeStroke } from "./stroke";

export const DrawingArt = memo(function DrawingArt({ item: i }: { item: BoardItem }) {
  const going = useSyncExternalStore(subscribeStroke, () => isErasing(i.id));
  const art = strokeArt(i, 0, 0);
  if (!art)
    return (
      <svg className={cx("b-draw", going && "going")} viewBox={`0 0 ${i.style.vw || i.w} ${i.style.vh || i.h}`} preserveAspectRatio="none" aria-hidden>
        <polyline points={i.text} style={{ stroke: i.color ?? INK, strokeWidth: i.style.stroke ?? 3 }} vectorEffect="non-scaling-stroke" />
      </svg>
    );
  return (
    <svg className={cx("b-draw", going && "going")} aria-hidden>
      {/* the usual ink is light on the dark board */}
      <path className={cx(art.area ? "area" : "line", art.color === INK && "ink")} d={art.d} style={art.area ? { fill: art.color } : { stroke: art.color, strokeWidth: art.width }} />
    </svg>
  );
});

/** Inside the board's SVG: the line under the pointer. */
export function StrokeDraft() {
  useSyncExternalStore(subscribeStroke, strokeVersion);
  const s = currentStroke();
  if (!s || s.pen.kind === "eraser") return null;
  const marker = s.pen.kind === "marker";
  return <path className={cx("b-pen-draft", marker && "marker", !marker && s.pen.color === INK && "ink")} d={smoothPath(shownPoints(s))} style={{ stroke: marker ? s.pen.marker : s.pen.color, strokeWidth: marker ? MARKER_WIDTH : s.pen.width }} />;
}
