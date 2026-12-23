import { useEffect, useRef } from "react";
import { slideNumbers } from "../../../lib/slideOrder";
import { cx } from "../../../lib/util";
import { thumbOf, usePictures } from "../slides/thumbs";
import type { LoadedBoard } from "../types";
import "../../../styles/board-slides.css";

/** Every slide over the presentation (G): a click goes there. Skipped ones are faded and can be opened from here. */
export function AllSlides({ board }: { board: LoadedBoard }) {
  const { items, refs, slideList, presenting, goToSlide, setOverview } = board;
  const pictures = usePictures(items);
  const numbers = slideNumbers(slideList.map((s) => s.skip));
  const grid = useRef<HTMLDivElement>(null);
  useEffect(() => {
    grid.current?.querySelector<HTMLElement>("[aria-current]")?.focus();
  }, []);
  return (
    <div className="b-allslides" role="dialog" aria-label="All slides" onPointerDown={(e) => e.stopPropagation()} onClick={() => setOverview(false)} onWheel={(e) => e.stopPropagation()}>
      <div
        ref={grid}
        className="b-allslides-grid"
        onKeyDown={(e) => {
          // arrows move between the slides: left and right by one, up and down by a row
          const all = [...e.currentTarget.querySelectorAll<HTMLElement>("button")];
          const at = all.indexOf(e.target as HTMLElement);
          const row = all.filter((b) => b.offsetTop === all[0]!.offsetTop).length;
          const d = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[e.key];
          if (at < 0 || d === undefined) return;
          e.preventDefault();
          all[at + d]?.focus();
        }}
      >
        {slideList.map((s, n) => (
          <button
            key={s.id ?? n}
            type="button"
            className={cx("b-allslide", s.skip && "skipped")}
            aria-current={n === presenting ? "true" : undefined}
            onClick={(e) => {
              e.stopPropagation();
              goToSlide(n);
            }}
          >
            <span className="b-allslide-pic">
              <img alt="" src={thumbOf(items, refs, s, pictures)} />
            </span>
            <span className="b-allslide-name">
              {numbers[n] ?? "Skipped"}
              {s.title ? ` · ${s.title}` : ""}
            </span>
          </button>
        ))}
      </div>
    </div>
  );
}
