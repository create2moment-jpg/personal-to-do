/** The pens beside the tools while the pen is in the hand. */
import { Eraser, Highlighter } from "lucide-react";
import { useSyncExternalStore } from "react";
import { MARKER_COLORS, PEN_COLORS, PEN_WIDTHS, pen, setPen, subscribePen } from "../../../lib/boardInk";
import { cx } from "../../../lib/util";
import "../../../styles/board-pen.css";

export function PenChoices() {
  const p = useSyncExternalStore(subscribePen, pen);
  return (
    <>
      {PEN_WIDTHS.map(([width, label]) => {
        const on = p.kind === "pen" && p.width === width;
        return (
          <button key={width} type="button" className={cx("btn icon sm ghost", on && "on")} aria-label={label} title={label} aria-pressed={on} onClick={() => setPen({ kind: "pen", width })}>
            <span className="b-pen-dot" style={{ width: width + 3, height: width + 3 }} />
          </button>
        );
      })}
      <button type="button" className={cx("btn icon sm ghost", p.kind === "marker" && "on")} aria-label="Marker" title="Marker: wide and see-through" aria-pressed={p.kind === "marker"} onClick={() => setPen({ kind: "marker" })}>
        <Highlighter />
      </button>
      <button type="button" className={cx("btn icon sm ghost", p.kind === "eraser" && "on")} aria-label="Eraser" title="Eraser: takes whole strokes it touches" aria-pressed={p.kind === "eraser"} onClick={() => setPen({ kind: "eraser" })}>
        <Eraser />
      </button>
      {p.kind !== "eraser" && (
        <>
          <span className="b-sep" />
          {(p.kind === "marker" ? MARKER_COLORS : PEN_COLORS).map((c) => {
            const on = (p.kind === "marker" ? p.marker : p.color) === c;
            return <button key={c} type="button" className={cx("b-swatch", on && "on")} style={{ background: c }} aria-label={`${p.kind === "marker" ? "Marker" : "Pen"} colour ${c}`} aria-pressed={on} onClick={() => setPen(p.kind === "marker" ? { marker: c } : { color: c })} />;
          })}
        </>
      )}
    </>
  );
}

export function PenPanel() {
  return (
    <div className="b-pen-panel" role="toolbar" aria-label="Pens" onPointerDown={(e) => e.stopPropagation()}>
      <PenChoices />
    </div>
  );
}
