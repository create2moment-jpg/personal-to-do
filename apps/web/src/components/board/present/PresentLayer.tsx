import { useEffect, useRef, useState } from "react";
import { slideArea } from "../../../lib/board";
import { framesOfItems } from "../../../lib/boardSteps";
import { nextShown, slideNumbers } from "../../../lib/slideOrder";
import { cx } from "../../../lib/util";
import { PresentBar } from "../../boardExtras";
import type { LoadedBoard } from "../types";
import { AllSlides } from "./AllSlides";
import { Pointer } from "./Pointer";
import { PresenterView } from "./PresenterView";
import { PresenterWindow } from "./PresenterWindow";
import { usePreload } from "./usePreload";
import "../../../styles/board-present.css";
import "../../../styles/board-slides.css";

const IDLE_MS = 3000;
/** P held longer than this and let go: the pointer goes again. A short press keeps it on. */
const HOLD_P_MS = 350;
const SWIPE = 60;

/** What lies over a slide while presenting: everything outside it covered, clicks and swipes, the pointer and the bar. */
export function PresentLayer({ board }: { board: LoadedBoard }) {
  const { items, presenting, show, stepCounts, slideList, vp, present, stopPresent, overview, setOverview, typed, type, presenter, keepPresenter, openPresenter, notice, meta } = board;
  // pictures of a later step are fetched when the slide opens, so they are there with their click
  const frameId = presenting === null ? null : (slideList[presenting]?.id ?? null);
  const places = frameId ? framesOfItems(items) : null;
  usePreload(places ? items.filter((i) => i.kind === "image" && places.get(i.id) === frameId).map((i) => i.text) : []);
  const [pointer, setPointer] = useState(false);
  const [idle, setIdle] = useState(false);
  const mouse = useRef<{ x: number; y: number } | null>(null);
  const on = useRef(pointer);
  on.current = pointer;

  // the bar and the mouse arrow go away after a while without movement
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const awake = (e?: PointerEvent) => {
      if (e) mouse.current = { x: e.clientX, y: e.clientY };
      setIdle(false);
      clearTimeout(timer);
      timer = setTimeout(() => setIdle(true), IDLE_MS);
    };
    awake();
    window.addEventListener("pointermove", awake);
    window.addEventListener("pointerdown", awake);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pointermove", awake);
      window.removeEventListener("pointerdown", awake);
    };
  }, []);

  // P: press for on and off, or hold it for as long as it is needed
  useEffect(() => {
    let since = 0;
    const down = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "p" || e.ctrlKey || e.metaKey || e.altKey) return;
      e.preventDefault();
      if (e.repeat) return;
      since = on.current ? 0 : performance.now();
      on.current = !on.current;
      setPointer(on.current);
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "p" || !since || performance.now() - since < HOLD_P_MS) return;
      since = 0;
      on.current = false;
      setPointer(false);
    };
    window.addEventListener("keydown", down);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down);
      window.removeEventListener("keyup", up);
    };
  }, []);

  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  if (presenting === null) return null;
  const slide = slideList[presenting];
  const count = stepCounts[presenting] ?? 0;
  const step = Math.min(show?.step ?? 0, count);
  const tap = (back: boolean) => present(back ? "back" : "next");
  const skip = slideList.map((s) => s.skip);
  const numbers = slideNumbers(skip);
  const number = numbers[presenting] ?? null;
  return (
    <div className={cx("b-show", idle && "idle")}>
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
        onClick={(e) => {
          type("");
          if (!swiped.current) tap(e.shiftKey);
        }}
      />
      {pointer && !overview && <Pointer start={mouse.current} slide={presenting} onTap={tap} />}
      {overview && <AllSlides board={board} />}
      {(typed || (notice && !presenter)) && (
        <div className="b-goto" role="status">
          {typed ? `Slide ${typed} · press Enter` : notice}
        </div>
      )}
      {presenter && (
        <PresenterWindow win={presenter} title={meta.title} onClosed={() => keepPresenter(null)}>
          <PresenterView board={board} />
        </PresenterWindow>
      )}
      <PresentBar
        index={number === null ? null : number - 1}
        total={skip.filter((s) => !s).length}
        title={slide?.title ?? ""}
        step={step}
        steps={count}
        atStart={nextShown(skip, presenting, -1) === null && step === 0}
        atEnd={nextShown(skip, presenting, 1) === null && step >= count}
        pointer={pointer}
        onPointer={() => setPointer(!pointer)}
        onStep={(d) => tap(d < 0)}
        overview={overview}
        onOverview={() => setOverview(!overview)}
        onPresenter={openPresenter}
        onExit={stopPresent}
      />
    </div>
  );
}
