import { ChevronLeft, ChevronRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { api } from "../../../lib/api";
import { type BoardItem, slides } from "../../../lib/board";
import { moveShow, notYet } from "../../../lib/boardSteps";
import { nextShown, slideNumbers } from "../../../lib/slideOrder";
import { thumbOf, usePictures } from "../slides/thumbs";
import type { LoadedBoard } from "../types";

const two = (n: number) => String(n).padStart(2, "0");
export const elapsed = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${s >= 3600 ? `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}` : Math.floor(s / 60)}:${two(s % 60)}`;
};

/** What the speaker sees: this slide as it is now, what the next press brings, the notes, the clock and the time so far. */
export function PresenterView({ board, onKeepOpen }: { board: LoadedBoard; onKeepOpen: () => void }) {
  const { items, refs, slideList, presenting, show, stepCounts, overview, setOverview, startedAt, typed, notice, meta } = board;
  // (asked for every few seconds anyway while a locked board is open; asking does not count as use)
  const lock = useQuery({ queryKey: ["lock"], queryFn: api.lockStatus, enabled: !!meta.locked, refetchInterval: 5000 });
  const pictures = usePictures(items);
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, []);
  if (presenting === null || !show) return null;
  const skip = slideList.map((s) => s.skip);
  const number = slideNumbers(skip)[presenting];
  const at = { slide: presenting, step: Math.min(show.step, stepCounts[presenting] ?? 0) };
  const next = moveShow(at, stepCounts, "next", skip);
  const last = next.slide === at.slide && next.step === at.step;
  const picture = (where: { slide: number; step: number }, s: ReturnType<typeof slides>[number]) => {
    const { hidden } = notYet(items, slideList.map((x) => x.id), where.slide, where.step);
    return thumbOf(items.filter((i: BoardItem) => !hidden.has(i.id)), refs, s, pictures);
  };
  const slide = slideList[presenting]!;
  const notes = slide.id ? items.find((i) => i.id === slide.id)?.style.notes : undefined;
  // the same keys as on the board, so a black screen or the grid is left first, as there
  const step = (key: string) => (overview ? setOverview(false) : void window.dispatchEvent(new KeyboardEvent("keydown", { key, cancelable: true })));
  const left = meta.locked && lock.data?.unlocked ? Math.ceil(lock.data.seconds_left - (now - lock.dataUpdatedAt) / 1000) : null;
  return (
    // (a portal's events climb the React tree: none of this window's may reach the board's own handlers)
    <div className="b-presenter" onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <header>
        <span className="b-presenter-where" aria-live="polite">
          {number === null ? "Skipped slide" : `Slide ${number} of ${skip.filter((s) => !s).length}`}
          {slide.title ? ` · ${slide.title}` : ""}
          {(stepCounts[presenting] ?? 0) > 0 ? ` · Step ${at.step} of ${stepCounts[presenting]}` : ""}
        </span>
        <span className="b-presenter-time" aria-label="Time since the start">
          {elapsed(now - startedAt)}
        </span>
        <span className="b-presenter-clock" aria-label="Clock">
          {new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}
        </span>
      </header>
      <section className="b-presenter-now" aria-label="On the screen now">
        <img alt={slide.title || "This slide"} src={picture(at, slide)} />
      </section>
      <section className="b-presenter-next" aria-label="Next">
        <h2>{last ? "That was the last" : next.slide === at.slide ? "Next step" : "Next slide"}</h2>
        {!last && <img alt="" src={picture(next, slideList[next.slide]!)} />}
      </section>
      <section className="b-presenter-notes" aria-label="Notes" tabIndex={0}>
        {typeof notes === "string" && notes.trim() ? notes : <span className="faint">No notes for this slide</span>}
      </section>
      <footer>
        <button type="button" className="btn" disabled={at.step === 0 && nextShown(skip, at.slide, -1) === null} onClick={() => step("ArrowLeft")}>
          <ChevronLeft aria-hidden /> Back
        </button>
        <button type="button" className="btn primary" disabled={last} onClick={() => step("ArrowRight")}>
          Next <ChevronRight aria-hidden />
        </button>
        {left !== null && left <= 60 && (
          <span className="b-presenter-lock" role="alert">
            The board locks in {Math.max(0, left)} s and the show ends.
            <button type="button" className="btn" onClick={onKeepOpen}>
              Keep open
            </button>
          </span>
        )}
        <span className="faint" role="status">
          {typed ? `Slide ${typed} · press Enter` : notice}
        </span>
      </footer>
    </div>
  );
}
