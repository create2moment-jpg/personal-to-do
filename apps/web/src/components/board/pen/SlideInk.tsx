/** Drawing over a slide while presenting. The strokes stay apart from the board: each slide has its own, and they are
 *  gone at the end of the show unless they are kept. */
import { pressed } from "../../../lib/keymap";
import { PenLine } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import type { BoardItem } from "../../../lib/board";
import { pen } from "../../../lib/boardInk";
import { isTypingTarget } from "../../../lib/util";
import type { LoadedBoard } from "../types";
import { DrawingArt, StrokeDraft } from "./DrawingArt";
import { PenChoices } from "./PenPanel";
import { beginStroke, dropStroke, endStroke, moveStroke } from "./stroke";

export const SLIDE_INK_TOAST = "slide-ink";

export function SlideInk({ board, slide }: { board: LoadedBoard; slide: number }) {
  const { vp, toWorld, meta, itemsRef, commit } = board;
  const [on, setOn] = useState(false);
  const [ink, setInk] = useState<ReadonlyMap<number, BoardItem[]>>(new Map());
  const here = ink.get(slide) ?? [];
  const set = (next: BoardItem[]) => setInk((m) => new Map(m).set(slide, next));

  /** Puts the strokes on the board, above what is there: one step to undo. */
  const keep = (strokes: BoardItem[]) => {
    let z = Math.max(0, ...itemsRef.current.map((i) => i.z));
    commit([...itemsRef.current, ...strokes.map((s) => ({ ...s, z: ++z }))]);
  };
  const all = useRef<BoardItem[]>([]);
  all.current = [...ink.values()].flat();
  const offer = useRef(() => undefined as void);
  offer.current = () => {
    const left = all.current;
    // nothing of a locked board is held on to after the show
    if (!left.length || meta.locked) return;
    toast("Drawings over the slides were not kept", { id: SLIDE_INK_TOAST, duration: 10_000, action: { label: "Keep on the board", onClick: () => keep(left) } });
  };
  useEffect(() => () => (dropStroke(), offer.current()), []);

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTypingTarget(e.target)) return;
      if (pressed(e, "present.draw") && !e.repeat) setOn((v) => !v);
      else if (e.key === "Escape" && on && !e.ctrlKey && !e.metaKey && !e.altKey) setOn(false); // back to the show, not out of it
      else return;
      e.preventDefault();
      e.stopImmediatePropagation();
    };
    window.addEventListener("keydown", down, true);
    return () => window.removeEventListener("keydown", down, true);
  }, [on]);

  const drawing = useRef(false);
  const up = () => {
    if (!drawing.current) return;
    drawing.current = false;
    const { made, erased } = endStroke(here.length + 1);
    if (made) set([...here, made]);
    else if (erased.size) set(here.filter((s) => !erased.has(s.id)));
  };
  return (
    <>
      <div
        className={on ? "b-slide-ink on" : "b-slide-ink"}
        data-testid="slide-ink"
        aria-hidden
        onPointerDown={(e) => {
          e.stopPropagation();
          if (e.button !== 0 || drawing.current) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          drawing.current = true;
          beginStroke(pen(), vp.zoom, toWorld(e.clientX, e.clientY), e, here);
        }}
        onPointerMove={(e) => drawing.current && moveStroke(e, toWorld, here)}
        onPointerUp={up}
        onPointerCancel={up}
        onClick={(e) => e.stopPropagation()}
        onWheel={(e) => e.stopPropagation()}
      >
        <div className="b-slide-ink-world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
          {here.map((s) => (
            <div key={s.id} className={s.style.pen === "marker" ? "b-drawing marker" : "b-drawing"} style={{ position: "absolute", left: s.x, top: s.y, width: s.w, height: s.h }}>
              <DrawingArt item={s} />
            </div>
          ))}
          <svg className="b-slide-draft">
            <StrokeDraft />
          </svg>
        </div>
      </div>
      <div className="b-ink-bar" role="toolbar" aria-label="Draw over the slide" onPointerDown={(e) => e.stopPropagation()}>
        <button type="button" className={on ? "btn icon sm ghost on" : "btn icon sm ghost"} aria-label="Draw over the slide" title="Draw over the slide — D. Not part of the board unless you keep it" aria-pressed={on} onClick={() => setOn(!on)}>
          <PenLine />
        </button>
        {on && <PenChoices />}
        {here.length > 0 && (
          <>
            <span className="b-sep" />
            <button type="button" className="btn sm ghost" onClick={() => set([])}>
              Clear
            </button>
            <button
              type="button"
              className="btn sm ghost"
              title="Put this slide's drawings on the board"
              onClick={() => {
                keep(here);
                set([]);
              }}
            >
              Keep on board
            </button>
          </>
        )}
      </div>
    </>
  );
}
