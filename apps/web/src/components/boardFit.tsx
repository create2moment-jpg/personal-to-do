import { Maximize2 } from "lucide-react";
import { useSyncExternalStore } from "react";
import { type BoardItem, fitItemText, fontEpoch, growToFit, isPinned, subscribeFont, textSpec } from "../lib/board";
import { cx } from "../lib/util";

/** The words of a sticky, shape or text item, shrunk to fit the box (never below a readable size). When even that is not enough
 *  the end fades out with a "…" sign; "Grow to fit" or editing shows everything. Display only: nothing is saved. */
export function FittedText({ item }: { item: BoardItem }) {
  useSyncExternalStore(subscribeFont, fontEpoch); // measure again when the font finishes loading or is changed in Settings
  const label = item.text || (item.kind === "text" ? "Text" : "");
  if (!item.text.trim()) return <div className="b-text">{label}</div>;
  const fit = fitItemText(item);
  const sp = textSpec(item);
  const round = item.kind === "shape" && (item.style.shape === "ellipse" || item.style.shape === "diamond");
  return (
    <>
    <div
      className={cx("b-text", fit.more && "more")}
      dir="auto"
      data-fit={fit.size}
      title={fit.more ? "More text: double-click to read it all, or use Grow to fit" : undefined}
      style={{ fontSize: fit.size === sp.base ? undefined : fit.size, ...(item.kind === "shape" ? { width: sp.w, maxHeight: sp.h, flex: "none" } : null), ...(round ? { textAlign: "center" } : null) }}
    >
      {label}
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
