import { keyLabel, useKeymap } from "../../lib/keymap";
import { Map as MapIcon, Maximize, Minus, Plus, Redo2, Undo2 } from "lucide-react";
import { Fragment, useEffect, useState } from "react";
import { toast } from "sonner";
import { setMisc } from "../../lib/miscPrefs";
import { cx } from "../../lib/util";
import { IconPicker } from "./IconPicker";
import { inShareView } from "../../lib/shareView";
import { InsertMenu } from "./InsertMenu";
import { BoardMarkup } from "../markup/BoardMarkup";
import { PenPanel } from "./pen/PenPanel";
import { SLIDE_INK_TOAST } from "./pen/SlideInk";
import { ShapeToolMenu } from "./ShapeControls";
import { TOOLS } from "./tools";
import type { LiveView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** The zoom in percent; it counts along while the board is being zoomed. */
function ZoomPercent({ live, zoom }: { live: LiveView; zoom: number }) {
  const [now, setNow] = useState(zoom);
  useEffect(() => setNow(zoom), [zoom]);
  useEffect(() => live.follow((v) => setNow(v.zoom)), [live]);
  return <span className="b-zoom-pct">{Math.round(now * 100)}%</span>;
}

/** The tools at the side of the canvas, and zoom. */
export function BoardTools({ board }: { board: LoadedBoard }) {
  useKeymap(); // the tools name the owner's keys
  const { tool, setTool, gridSnap, setGridSnap, voting, liveView, vp, showMap, toggleMap, zoomAt, fit, undo, redo, smart } = board;
  // the offer to keep drawings from a show goes with the board it was made for
  useEffect(() => () => void toast.dismiss(SLIDE_INK_TOAST), []);
  return (
    <>
      <div className="b-tools" role="toolbar" aria-label="Board tools" onPointerDown={(e) => e.stopPropagation()}>
        {TOOLS.map((t) => (
          <Fragment key={t.id}>
          <button disabled={voting} className={cx("btn icon ghost", tool === t.id && "on")} aria-pressed={tool === t.id} aria-label={keyLabel(`board.tool.${t.id}`) ? `${t.label} (${keyLabel(`board.tool.${t.id}`)})` : t.label} title={(inShareView && t.id === "frame") || !keyLabel(`board.tool.${t.id}`) ? t.label : `${t.label} — ${keyLabel(`board.tool.${t.id}`)}`} onClick={() => setTool(t.id)}>
            <t.icon />
          </button>
          {t.id === "shape" && tool === "shape" && <ShapeToolMenu board={board} />}
          </Fragment>
        ))}
        <InsertMenu board={board} />
        <span className="b-sep h" />
        <button className="btn icon ghost" aria-label="Undo" title="Undo — Ctrl+Z" onClick={undo}>
          <Undo2 />
        </button>
        <button className="btn icon ghost" aria-label="Redo" title="Redo — Ctrl+Shift+Z" onClick={redo}>
          <Redo2 />
        </button>
      </div>

      {tool === "pen" && !voting && <PenPanel />}
      <IconPicker board={board} />
      <BoardMarkup board={board} />

      <div className="b-zoom" onPointerDown={(e) => e.stopPropagation()}>
        <label className="b-snap" title="Snap to other items and to a 10 px grid. Hold Ctrl (Cmd on a Mac) while dragging to place freely.">
          <input type="checkbox" checked={gridSnap} onChange={(e) => setGridSnap(e.target.checked)} /> Snap
        </label>
        <label className="b-snap" title="Smart drawing: arrows that fit, and suggestions to line things up. Nothing moves until you apply it.">
          <input type="checkbox" aria-label="Smart drawing" checked={smart} onChange={(e) => setMisc({ smart: e.target.checked })} /> Smart<span className="b-smart-long"> drawing</span>
        </label>
        <button className="btn icon sm ghost" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
          <Minus />
        </button>
        <ZoomPercent live={liveView} zoom={vp.zoom} />
        <button className="btn icon sm ghost" aria-label="Zoom in" onClick={() => zoomAt(1.2)}>
          <Plus />
        </button>
        <button className="btn icon sm ghost" aria-label="Fit to content" title="Fit — Shift+1" onClick={fit}>
          <Maximize />
        </button>
        <button className="btn icon sm ghost" aria-label={showMap ? "Hide minimap" : "Show minimap"} aria-pressed={showMap} onClick={toggleMap}>
          <MapIcon />
        </button>
      </div>
    </>
  );
}
