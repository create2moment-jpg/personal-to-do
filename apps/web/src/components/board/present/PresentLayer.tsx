import { useRef } from "react";
import { slideArea } from "../../../lib/board";
import { PresentBar } from "../../boardExtras";
import type { LoadedBoard } from "../types";
import "../../../styles/board-present.css";

const SWIPE = 60;

/** What lies over a slide while presenting: everything outside it covered, clicks and swipes, and the bar. */
export function PresentLayer({ board }: { board: LoadedBoard }) {
  const { presenting, show, stepCounts, slideList, vp, present, stopPresent } = board;
  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  if (presenting === null) return null;
  const slide = slideList[presenting];
  const count = stepCounts[presenting] ?? 0;
  const step = Math.min(show?.step ?? 0, count);
  const tap = (back: boolean) => present(back ? "back" : "next");
  return (
    <>
      {slide && (
        <div
          className="b-present-spot"
          aria-hidden
          style={(() => {
            const a = slideArea(slide);
            return { left: a.x * vp.zoom + vp.x, top: a.y * vp.zoom + vp.y, width: a.w * vp.zoom, height: a.h * vp.zoom };
          })()}
        />
      )}
      <div
        className="b-present-cover"
        aria-hidden
        onPointerDown={(e) => {
          e.stopPropagation();
          swipe.current = { x: e.clientX, y: e.clientY };
          swiped.current = false;
        }}
        onPointerUp={(e) => {
          const from = swipe.current;
          if (!from) return;
          const dx = e.clientX - from.x;
          if (Math.abs(dx) < SWIPE || Math.abs(dx) < Math.abs(e.clientY - from.y)) return;
          swiped.current = true;
          tap(dx > 0);
        }}
        onWheel={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onClick={(e) => !swiped.current && tap(e.shiftKey)}
      />
      <PresentBar
        index={presenting}
        total={slideList.length}
        title={slide?.title ?? ""}
        step={step}
        steps={count}
        atStart={presenting === 0 && step === 0}
        atEnd={presenting >= slideList.length - 1 && step >= count}
        onStep={(d) => tap(d < 0)}
        onExit={stopPresent}
      />
    </>
  );
}
