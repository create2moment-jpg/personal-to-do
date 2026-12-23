import { Maximize2 } from "lucide-react";
import { useCallback, useRef, useSyncExternalStore } from "react";
import { alignOf, boldWeight, type BoardItem, fitItemText, fontEpoch, growToFit, isPinned, subscribeFont, textSpec } from "../lib/board";
import { cx } from "../lib/util";
import { FormattedText } from "./board/FormattedText";

/** The words of a sticky, shape or text item, shrunk to fit the box (never below a readable size). When even that is not enough
 *  the end fades out with a "…" sign; "Grow to fit" or editing shows everything. Display only: nothing is saved. */
export function FittedText({ item, selected = false, onTick }: { item: BoardItem; selected?: boolean; onTick?: (id: string, at: number) => void }) {
  useSyncExternalStore(subscribeFont, fontEpoch); // measure again when the font finishes loading or is changed in Settings
  const latest = useRef(onTick);
  latest.current = onTick;
  const tick = useCallback((at: number) => latest.current?.(item.id, at), [item.id]); // always the same, so that a drag draws no text again
  const label = item.text || (item.kind === "text" ? "Text" : "");
  if (!item.text.trim()) return <div className="b-text">{label}</div>;
  const fit = fitItemText(item);
  const sp = textSpec(item);
  const align = alignOf(item);
  const round = item.kind === "shape" && (item.style.shape === "ellipse" || item.style.shape === "diamond");
  return (
    <>
    <div
      className={cx("b-text", fit.more && "more")}
      dir="auto"
      data-fit={fit.size}
      title={fit.more ? "More text: double-click to read it all, or use Grow to fit" : undefined}
      style={{ fontSize: fit.size === sp.base ? undefined : fit.size, ...(item.kind === "shape" ? { width: sp.w, maxHeight: sp.h, flex: "none" } : null), ...(align ? { textAlign: align } : round ? { textAlign: "center" } : null) }}
    >
      {fit.paras ? <FormattedText paras={fit.paras} bold={boldWeight(sp.bold)} reachable={selected} onTick={onTick && tick} /> : label}
    </div>
    {fit.more && (
      <span className="b-more" aria-hidden>
        …
      </span>
    )}
    </>
  );
}

/** Toolbar button: make the selected items tall enough to show all their text at the chosen size (one undo step). */
export function GrowToFit({ items, onGrow }: { items: BoardItem[]; onGrow: (grown: Map<string, number>) => void }) {
  const grown = new Map<string, number>();
  for (const i of items) {
    if (isPinned(i)) continue; // a pinned item keeps its size
    const g = growToFit(i);
    if (g) grown.set(i.id, g.h);
  }
  if (grown.size === 0) return null;
  return (
    <button className="btn sm ghost" aria-label="Grow to fit" title="Make the box tall enough to show all its text" onClick={() => onGrow(grown)}>
      <Maximize2 /> Grow to fit
    </button>
  );
}
