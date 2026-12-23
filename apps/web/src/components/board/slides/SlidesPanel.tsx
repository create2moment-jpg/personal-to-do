import { ChevronDown, Eye, EyeOff, NotebookPen, X } from "lucide-react";
import { memo, useRef, useState } from "react";
import type { BoardItem, CardRef } from "../../../lib/board";
import { loadGone } from "../../../lib/boardGone";
import { movedTo, slideNumbers, withOrder } from "../../../lib/slideOrder";
import { cx } from "../../../lib/util";
import { inShareView } from "../../../lib/shareView";
import type { LoadedBoard } from "../types";
import { thumbOf, usePictures } from "./thumbs";
import { useHeldText } from "./useHeldText";
import "../../../styles/board-slides.css";

export function SlidesButton({ board }: { board: LoadedBoard }) {
  const { slidesOpen, setSlidesOpen, voting } = board;
  return (
    <button className="btn icon sm ghost" aria-label="Slides" aria-pressed={slidesOpen} disabled={voting} title="Slides: order, skip and name the frames (Shift+F)" onClick={() => setSlidesOpen(!slidesOpen)}>
      <ChevronDown aria-hidden />
    </button>
  );
}

type Slide = LoadedBoard["slideList"][number];

/** The frames as slides, beside the board: drag one to set the order. */
export function SlidesPanel({ board }: { board: LoadedBoard }) {
  const { slidesOpen, presenting } = board;
  return slidesOpen && presenting === null && !board.voting ? <Slides board={board} /> : null;
}

function Slides({ board }: { board: LoadedBoard }) {
  const { items, refs, itemsRef, boardId, goneRef, commit, slideList, setSlidesOpen, setSel, centerOn, announce, held, liveView, screen } = board;
  const pictures = usePictures(items);
  const framed = slideList.filter((s): s is Slide & { id: string } => s.id !== null);
  const ids = framed.map((s) => s.id);
  const numbers = slideNumbers(framed.map((s) => s.skip));
  const list = useRef<HTMLOListElement>(null);
  /** A slide being dragged, and the place it would go to (counted in the list as it is). */
  const [drag, setDrag] = useState<{ id: string; to: number } | null>(null);
  const moved = useRef(false);
  const press = useRef<{ x: number; y: number } | null>(null);
  /** The slide whose notes are open for writing. */
  const [writing, setWriting] = useState<string | null>(null);
  const notesOf = (id: string) => String(items.find((i) => i.id === id)?.style.notes ?? "");

  const move = (id: string, to: number) => {
    const next = movedTo(ids, id, to);
    if (next.join() === ids.join()) return;
    commit(withOrder(itemsRef.current, next));
    announce(`Slide moved to place ${next.indexOf(id) + 1} of ${next.length}`);
  };
  const placeAt = (y: number) => {
    const rows = [...(list.current?.children ?? [])];
    const n = rows.findIndex((r) => y < r.getBoundingClientRect().top + r.getBoundingClientRect().height / 2);
    return n < 0 ? rows.length : n;
  };
  const patch = (id: string, change: (f: BoardItem) => BoardItem) => commit(itemsRef.current.map((i) => (i.id === id ? change(i) : i)));
  /** Typed words are saved on their frame. When it has been deleted on another tab or device meanwhile, the frame as it was,
   *  with the words, goes to the same "Restore" offer as any other text typed on a deleted item. */
  const keepTyped = (frame: BoardItem, change: (f: BoardItem) => BoardItem) => {
    if (itemsRef.current.some((i) => i.id === frame.id)) return patch(frame.id, change);
    goneRef.current([change(loadGone(boardId).find((i) => i.id === frame.id) ?? frame)]);
  };
  const show = (s: Slide & { id: string }) => {
    setSel(new Set([s.id]));
    centerOn(s.x + s.w / 2, s.y + s.h / 2, Math.min(1.5, Math.max(0.1, Math.min((screen.w - 420) / s.w, (screen.h - 120) / s.h, liveView.current.zoom))));
  };

  return (
    <aside
      className="b-comments-panel b-ideas b-slides"
      role="complementary"
      aria-label="Slides"
      onPointerDown={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
      onWheel={(e) => e.stopPropagation()}
      onKeyDown={(e) => {
        e.stopPropagation();
        if (e.key === "Escape" && !e.defaultPrevented) setSlidesOpen(false);
      }}
    >
      <div className="b-panel-head">
        <strong>Slides</strong>
        <button type="button" className="btn icon sm ghost" aria-label="Close slides" onClick={() => setSlidesOpen(false)}>
          <X />
        </button>
      </div>
      {framed.length === 0 ? (
        <p className="faint b-panel-empty">Draw frames (F) around what belongs together. Each frame is one slide.</p>
      ) : (
        <p className="faint">Drag to set the order, or use Alt with the arrow keys.</p>
      )}
      <ol ref={list} className={cx(drag && "dragging")}>
        {framed.map((s, n) => (
          <li key={s.id} data-slide-row={s.id} className={cx("b-slide", s.skip && "skipped", drag?.id === s.id && "lifted", drag && drag.to === n && "drop-before", drag && drag.to === framed.length && n === framed.length - 1 && "drop-after")}>
            <span className="b-slide-no" aria-hidden>
              {numbers[n] ?? "–"}
            </span>
            <button
              type="button"
              className="b-slide-pic"
              aria-label={`${s.title || "Untitled slide"}, ${s.skip ? "skipped" : `slide ${numbers[n]}`}`}
              title="Drag to move; click to show it on the board"
              onPointerDown={(e) => {
                if (e.button !== 0) return;
                e.currentTarget.setPointerCapture(e.pointerId);
                press.current = { x: e.clientX, y: e.clientY };
                moved.current = false;
              }}
              onPointerMove={(e) => {
                const from = press.current;
                if (!from || (!moved.current && Math.hypot(e.clientX - from.x, e.clientY - from.y) < 6)) return;
                moved.current = true;
                setDrag({ id: s.id, to: placeAt(e.clientY) });
              }}
              onPointerUp={(e) => {
                if (press.current && moved.current) move(s.id, placeAt(e.clientY));
                press.current = null;
                setDrag(null);
              }}
              onPointerCancel={() => {
                press.current = null;
                setDrag(null);
              }}
              onClick={() => !moved.current && show(s)}
              onKeyDown={(e) => {
                const d = e.key === "ArrowUp" ? -1 : e.key === "ArrowDown" ? 1 : 0;
                if (!d || !e.altKey) return;
                e.preventDefault();
                move(s.id, d < 0 ? n - 1 : n + 2);
                const self = e.currentTarget;
                requestAnimationFrame(() => self.focus());
              }}
            >
              <Thumb items={items} refs={refs} slide={s} pictures={pictures} />
            </button>
            <Name slide={s} n={n} held={held} save={(text) => keepTyped(items.find((i) => i.id === s.id)!, (f) => ({ ...f, text }))} />
            <button
              type="button"
              className="btn icon sm ghost b-slide-skip"
              aria-pressed={s.skip}
              aria-label={`Skip ${s.title || "untitled slide"}`}
              title={s.skip ? "Skipped when presenting and in the PDF" : "Skip this one"}
              onClick={() => patch(s.id, (f) => ({ ...f, style: { ...f.style, skip: s.skip ? undefined : true } }))}
            >
              {s.skip ? <EyeOff /> : <Eye />}
            </button>
            {!inShareView && <button
              type="button"
              className={cx("btn icon sm ghost b-slide-notes-toggle", notesOf(s.id) && "has")}
              aria-expanded={writing === s.id}
              aria-label={`Notes for ${s.title || "untitled slide"}`}
              title="Speaker notes: shown only in your presenter window"
              onClick={() => setWriting(writing === s.id ? null : s.id)}
            >
              <NotebookPen />
            </button>}
            {writing === s.id && !inShareView && <Notes stored={notesOf(s.id)} held={held} label={`Speaker notes for ${s.title || "untitled slide"}`} save={(text) => keepTyped(items.find((i) => i.id === s.id)!, (f) => ({ ...f, style: { ...f.style, notes: text || undefined } }))} />}
          </li>
        ))}
      </ol>
    </aside>
  );
}

const Thumb = memo(
  function Thumb({ items, refs, slide, pictures }: { items: BoardItem[]; refs: Record<string, CardRef>; slide: Slide; pictures: Record<string, string> }) {
    return <img alt="" draggable={false} src={thumbOf(items, refs, slide, pictures)} />;
  },
  (a, b) => a.items === b.items && a.refs === b.refs && a.pictures === b.pictures && a.slide.id === b.slide.id,
);

function Name({ slide, n, held, save }: { slide: Slide; n: number; held: Set<() => boolean>; save: (text: string) => void }) {
  const { revert, ...field } = useHeldText(slide.title, save, held, " / ");
  return (
    <input
      className="b-slide-name"
      aria-label={`Name of slide ${n + 1}`}
      placeholder="Untitled slide"
      maxLength={200}
      {...field}
      onKeyDown={(e) => {
        if (e.key === "Enter") e.currentTarget.blur();
        if (e.key === "Escape") {
          e.preventDefault(); // the panel stays
          revert();
        }
      }}
    />
  );
}

/** The most that can be written for one slide (the server takes more, so two people's notes can be joined). */
const MAX_NOTES = 4000;

function Notes({ stored, held, label, save }: { stored: string; held: Set<() => boolean>; label: string; save: (text: string) => void }) {
  const { revert: _revert, ...field } = useHeldText(stored, save, held, "\n\n");
  return (
    <div className="b-slide-notes">
      <textarea className="textarea" aria-label={label} placeholder="What you want to say. Only you see this." autoFocus maxLength={MAX_NOTES} {...field} />
      {field.value.length > MAX_NOTES * 0.75 && (
        <span role="status">
          {field.value.length.toLocaleString()} of {MAX_NOTES.toLocaleString()} characters
        </span>
      )}
    </div>
  );
}
