import { useEffect, useState } from "react";
import { isBox } from "../../lib/board";
import type { Side } from "../../lib/boardArrows";
import type { LoadedBoard } from "./types";

const SIDES: [Side, string][] = [
  ["up", "above"],
  ["right", "to the right"],
  ["down", "below"],
  ["left", "to the left"],
];
/** How far from the item's edge a dot stands, in screen pixels. */
const OUT = 10;

/** Quick connect: four dots around the item under the pointer (or the selected one). Drag a dot to link, click it to add a linked
 *  item on that side. It has its own state, so moving the pointer over a big board does not draw the board again. */
export function QuickDots({ board }: { board: LoadedBoard }) {
  const { items, sel, tool, drag, editing, cell, voting, presenting, stage, vp, addLinked } = board;
  const [hover, setHover] = useState<string | null>(null);
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const over = (e: PointerEvent) => {
      const at = e.target as Element;
      if (e.pointerType === "touch" || at.closest("[data-dot]")) return; // on a finger's tap the item is selected: enough
      setHover(at.closest<HTMLElement>("[data-item]")?.dataset.item ?? null);
    };
    const out = () => setHover(null);
    el.addEventListener("pointerover", over);
    el.addEventListener("pointerleave", out);
    return () => {
      el.removeEventListener("pointerover", over);
      el.removeEventListener("pointerleave", out);
    };
  }, [stage]);
  if (tool !== "select" || drag || editing || cell || voting || presenting !== null) return null;
  if (items.some((i) => sel.has(i.id) && i.kind === "connector")) return null; // the handles of the selected arrow are what matters now
  const box = (id: string | null | undefined) => items.find((i) => i.id === id && isBox(i));
  const under = box(hover);
  // a frame fills the space between items: it shows its dots only when it is selected
  const item = under && (under.kind !== "frame" || sel.has(under.id)) ? under : sel.size === 1 ? box([...sel][0]) : undefined;
  if (!item) return null;
  const k = 1 / vp.zoom; // the dots keep their size on the screen
  return (
    <>
      {SIDES.map(([side, where]) => {
        const flat = side === "left" || side === "right";
        if ((flat ? item.h : item.w) * vp.zoom < 28) return null; // too small to aim at
        const x = side === "right" ? item.x + item.w : side === "left" ? item.x : item.x + item.w / 2;
        const y = side === "down" ? item.y + item.h : side === "up" ? item.y : item.y + item.h / 2;
        const dx = side === "right" ? OUT * k : side === "left" ? -OUT * k : 0;
        const dy = side === "down" ? OUT * k : side === "up" ? -OUT * k : 0;
        // never in the way of another item: a click there is meant for that one
        if (items.some((i) => i !== item && isBox(i) && i.kind !== "frame" && x + dx > i.x && x + dx < i.x + i.w && y + dy > i.y && y + dy < i.y + i.h)) return null;
        return (
          <button
            key={side}
            type="button"
            tabIndex={-1}
            data-dot={side}
            data-dot-of={item.id}
            className={`b-dot ${side}`}
            aria-label={`Drag to connect, or click to add a linked item ${where}`}
            title={`Drag to connect, or click to add a linked item ${where}`}
            style={{ left: x, top: y, transform: `scale(${k})` }}
            onClick={(e) => e.detail === 0 && addLinked(item.id, side)} // a screen reader's click; the pointer is handled by the board
          />
        );
      })}
    </>
  );
}
