import { pressed } from "../../../lib/keymap";
import { useEffect, useRef, useState } from "react";
import { slideArea } from "../../../lib/board";
import { framesOfItems, notYet } from "../../../lib/boardSteps";
import { itemAt } from "../../../lib/slideZoom";
import { nextShown, slideNumbers } from "../../../lib/slideOrder";
import { cx } from "../../../lib/util";
import { PresentBar } from "../../boardExtras";
import { SlideInk } from "../pen/SlideInk";
import type { LoadedBoard } from "../types";
import { AllSlides } from "./AllSlides";
import { Blackout } from "./Blackout";
import { Pointer } from "./Pointer";
import { PresenterView } from "./PresenterView";
import { PresenterWindow } from "./PresenterWindow";
import { useKeepOpen } from "./useKeepOpen";
import { usePreload } from "./usePreload";
import "../../../styles/board-present.css";
import "../../../styles/board-slides.css";

const IDLE_MS = 3000;
/** P held longer than this and let go: the pointer goes again. A short press keeps it on. */
const HOLD_P_MS = 350;
const SWIPE = 60;
const DOUBLE_MS = 260;

/** What lies over a slide while presenting: everything outside it covered, clicks and swipes, the pointer and the bar. */
export function PresentLayer({ board }: { board: LoadedBoard }) {
  const { items, presenting, show, stepCounts, slideList, vp, present, stopPresent, overview, setOverview, typed, type, presenter, keepPresenter, openPresenter, notice, meta, zoomed, zoomTo, gliding, toWorld } = board;
  // pictures of a later step are fetched when the slide opens, so they are there with their click
  const frameId = presenting === null ? null : (slideList[presenting]?.id ?? null);
  const places = frameId ? framesOfItems(items) : null;
  usePreload(places ? items.filter((i) => i.kind === "image" && places.get(i.id) === frameId).map((i) => i.text) : []);
  const { used, keep } = useKeepOpen(!!meta.locked);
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
    let held = ""; // the physical key that switched it on, so that letting go of it is known
    const down = (e: KeyboardEvent) => {
      if (!pressed(e, "present.pointer")) return;
      e.preventDefault();
      if (e.repeat) return;
      since = on.current ? 0 : performance.now();
      held = e.code;
      on.current = !on.current;
      setPointer(on.current);
    };
    const up = (e: KeyboardEvent) => {
      if (e.code !== held || !since || performance.now() - since < HOLD_P_MS) return;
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

  const tap = (back: boolean) => present(back ? "back" : "next");
  /** The item of the slide at a point of the screen, if it has been shown. */
  const under = (x: number, y: number) => {
    const slide = presenting === null ? undefined : slideList[presenting];
    if (!slide || !show) return null;
    const { hidden } = notYet(items, slideList.map((s) => s.id), presenting!, show.step);
    const at = toWorld(x, y);
    return itemAt(items, hidden, slide, at.x, at.y);
  };
  // Z: in on what the mouse is on, and back
  const zoomKey = useRef<() => void>(() => undefined);
  zoomKey.current = () => {
    if (zoomed) return zoomTo(null);
    const item = mouse.current && !overview ? under(mouse.current.x, mouse.current.y) : null;
    if (item) zoomTo(item.id);
  };
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (e.repeat || !pressed(e, "present.zoom")) return;
      e.preventDefault();
      zoomKey.current();
    };
    window.addEventListener("keydown", down);
    return () => window.removeEventListener("keydown", down);
  }, []);
  /** A click on an item waits a moment for a second one (zoom); anywhere else it moves on at once. */
  const waiting = useRef<ReturnType<typeof setTimeout>>();
  const backAt = useRef(0);
  const advance = useRef(tap);
  advance.current = tap;
  useEffect(() => () => clearTimeout(waiting.current), []);
  const click = (e: React.MouseEvent) => {
    clearTimeout(waiting.current);
    if (zoomed) {
      backAt.current = performance.now();
      return zoomTo(null);
    }
    if (e.detail > 1 && performance.now() - backAt.current < 500) return; // the rest of the double click that came back
    const item = e.shiftKey ? null : under(e.clientX, e.clientY);
    if (!item) return advance.current(e.shiftKey);
    if (e.detail === 2) zoomTo(item.id);
    else waiting.current = setTimeout(() => advance.current(false), DOUBLE_MS);
  };

  const swipe = useRef<{ x: number; y: number } | null>(null);
  const swiped = useRef(false);
  if (presenting === null) return null;
  const slide = slideList[presenting];
  const count = stepCounts[presenting] ?? 0;
  const step = Math.min(show?.step ?? 0, count);
  const skip = slideList.map((s) => s.skip);
  const numbers = slideNumbers(skip);
  const number = numbers[presenting] ?? null;
  return (
    <div className={cx("b-show", idle && "idle", gliding && "gliding")}>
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
          if (!swiped.current) click(e);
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
        <PresenterWindow win={presenter} title={meta.title} onClosed={() => keepPresenter(null)} onUse={used}>
          <PresenterView board={board} onKeepOpen={keep} />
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
      <SlideInk board={board} slide={presenting} />
      <Blackout />
    </div>
  );
}
