import { useLayoutEffect, useRef } from "react";
import type { ViewPort } from "../../lib/boardZoom";
import type { LoadedBoard } from "./types";
import { isStale } from "./useLiveView";

const CELL = 20;
const wrap = (n: number, by: number) => ((n % by) + by) % by;

/** The dots of the canvas, which move and grow with the board. They are a layer of their own that is only shifted and scaled
 *  while the view moves: drawing the pattern again for every frame would cost more than everything else on the board. */
export function DotGrid({ board }: { board: LoadedBoard }) {
  const { liveView, vp, screen } = board;
  const el = useRef<HTMLDivElement>(null);
  const paint = useRef<(v: ViewPort, moving: boolean) => void>(() => undefined);
  const drawn = useRef(0);
  paint.current = (v, moving) => {
    const s = el.current?.style;
    if (!s) return;
    const cell = CELL * v.zoom;
    if (!moving || isStale(drawn.current, v.zoom)) {
      // one cell of margin at the start, and enough at the end to still cover the canvas when it is scaled down
      drawn.current = v.zoom;
      s.backgroundSize = `${cell}px ${cell}px`;
      s.left = s.top = `${-cell}px`;
      s.width = `${screen.w * 1.6 + 2 * cell}px`;
      s.height = `${screen.h * 1.6 + 2 * cell}px`;
      s.transformOrigin = `${cell}px ${cell}px`;
    }
    s.transform = `translate(${wrap(v.x, cell)}px, ${wrap(v.y, cell)}px) scale(${v.zoom / drawn.current})`;
  };
  useLayoutEffect(() => liveView.follow((v, moving) => paint.current(v, moving)), [liveView]);
  useLayoutEffect(() => paint.current(vp, false), [vp, screen]);
  return <div ref={el} className="board-dots" aria-hidden />;
}
