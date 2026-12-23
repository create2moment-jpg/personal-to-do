import { readWords, usePictureReading } from "../../lib/readPicture";
import { useLayoutEffect, useRef, useState } from "react";
import { AlignCenterHorizontal, ArrowUpRight, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, BringToFront, Circle, Copy, Diamond, LayoutGrid, MessageSquare, ScanText, Minus, MoreHorizontal, Network, Pin, PinOff, Plus, SendToBack, Square, Trash2, Wand2, Waypoints } from "lucide-react";
import { align, bounds, distribute, hasFormat, isBox, isKanbanColumn, isPinned, PALETTE, tidy } from "../../lib/board";
import { arrowShape } from "../../lib/boardArrows";
import { withArrowsBetween } from "../../lib/boardCopy";
import { fitArrows } from "../../lib/boardFit";
import { canTidy } from "../../lib/boardSuggest";
import { MORE_LABEL } from "../../lib/textFormat";
import { cx } from "../../lib/util";
import { inShareView } from "../../lib/shareView";
import { GrowToFit } from "../boardFit";
import { markUp } from "../markup/BoardMarkup";
import { ArrowControls } from "./ArrowControls";
import { EditDrawingButton } from "./draw/DrawPanel";
import { TurnIntoButton } from "./outcome/TurnInto";
import { EditingTools, FormatPanel, leftBar, MoreText } from "./FormatControls";
import { GroupButtons } from "./GroupControls";
import { isIconItem } from "../../lib/boardShapes";
import { ShapeSelectionControls } from "./ShapeControls";
import { StepsButton } from "./steps/Steps";
import { activeEditor, useEditorOpen } from "./activeEditor";
import { useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** The toolbar above the selection. */
export function SelectionToolbar({ board }: { board: LoadedBoard }) {
  const {
    items, sel, editing, drag, voting, liveView, vp, update, removeSelection, addComment, arrange, connectSelected, smart, setMenu, fitSelected, tidySelected, groupSelected, ungroupSelected, mindLayout, addColumn, topZ, tableOp, toggleHeader, duplicate,
  } = board;
  const links = items.filter((i) => i.kind === "connector");
  const selected = items.filter((i) => sel.has(i.id));
  const arrows = selected.length > 0 && selected.every((i) => i.kind === "connector") ? selected : [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const ends = arrows.flatMap((c) => arrowShape(c, byId) ?? []).flatMap((s) => [s.from, s.to]);
  const selBox = arrows.length ? (ends.length ? { x: Math.min(...ends.map((p) => p.x)), y: Math.min(...ends.map((p) => p.y)) } : null) : bounds(selected);
  const one = selected.length === 1 ? selected[0]! : null;
  const reading = usePictureReading().data;
  const at = (v: typeof vp) => ({ left: selBox ? Math.max(8, selBox.x * v.zoom + v.x) : 0, top: selBox ? Math.max(8, selBox.y * v.zoom + v.y - 52) : 0 });
  const edited = editing ? byId.get(editing) : undefined;
  const text = edited && hasFormat(edited) ? edited : null;
  /** How big the format buttons are, open or closed; measured after each render. */
  const measured = useRef({ text: { w: 0, h: 44 }, panel: { w: 0, h: 200 } });
  /** Above a box of the board, or below it when there is no room, and always all of it on the canvas. */
  const beside = (v: typeof vp, box: { x: number; y: number; h?: number } | null, { w, h }: { w: number; h: number }, gap: number) => {
    if (!box) return { left: 0, top: 0 };
    const { screen } = liveView;
    const above = box.y * v.zoom + v.y - gap - h;
    const below = (box.y + (box.h ?? 0)) * v.zoom + v.y + 26;
    return { left: Math.max(8, Math.min(box.x * v.zoom + v.x, screen.w - w - 12)), top: above >= 8 ? above : Math.max(8, Math.min(below, screen.h - h - 8)) };
  };
  const atText = (v: typeof vp) => beside(v, text, measured.current.text, 8);
  useEditorOpen(); // its buttons come with it: measure again
  const [more, setMore] = useState(false);
  const textBar = useFollowView<HTMLDivElement>(liveView, atText);
  const bar = useFollowView<HTMLDivElement>(liveView, at);
  /** The opened format buttons: above the toolbar, or below it when there is no room. */
  const atPanel = (v: typeof vp) => beside(v, selBox, measured.current.panel, 58);
  const panel = useFollowView<HTMLDivElement>(liveView, atPanel);
  useLayoutEffect(() => {
    for (const [el, k, place] of [[textBar.current, "text", atText], [panel.current, "panel", atPanel]] as const) {
      if (!el) continue;
      measured.current[k] = { w: el.offsetWidth, h: el.offsetHeight };
      const p = place(liveView.current);
      Object.assign(el.style, { left: `${p.left}px`, top: `${p.top}px` });
    }
  });
  return (
    <>
      {text && (
        <div
          ref={textBar}
          className="b-toolbar b-text-bar"
          role="toolbar"
          aria-label={MORE_LABEL}
          style={atText(vp)}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()} // the text box keeps the focus
          onBlur={leftBar}
          onKeyDown={(e) => {
            e.stopPropagation(); // the board's own keys are not meant here
            if (e.key === "Escape") activeEditor()?.focus();
          }}
        >
          <div className="b-tf-tools">
            <EditingTools more={more} onMore={() => setMore(!more)} />
          </div>
          {more && <FormatPanel items={[text]} words={false} onStyle={(patch) => update([text.id], patch)} onItems={(patch) => update([text.id], patch)} />}
        </div>
      )}
      {more && selBox && !drag && !editing && !voting && selected.some(hasFormat) && (
        <div ref={panel} className="b-toolbar b-text-panel" role="toolbar" aria-label={MORE_LABEL} style={atPanel(vp)} onPointerDown={(e) => e.stopPropagation()}>
          <FormatPanel items={selected} words onStyle={(patch) => update(sel, patch)} onItems={(patch) => update(sel, patch)} />
        </div>
      )}
      {selBox && !drag && !editing && !voting && (
        <div ref={bar} className="b-toolbar" role="toolbar" aria-label="Selection" style={at(vp)} onPointerDown={(e) => e.stopPropagation()}>
          {!inShareView && <TurnIntoButton board={board} />}
          {one?.kind === "frame" && <StepsButton board={board} frame={one} />}
          {one?.kind === "image" && !isPinned(one) && (
            <button className="btn sm ghost" title="Crop, black out, arrows, numbers: a new picture takes its place" onClick={() => markUp({ board: board.boardId, item: one.id, name: one.text })}>
              Mark up
            </button>
          )}
          <EditDrawingButton board={board} />
          {selected.some((i) => i.kind === "sticky" || i.kind === "shape" || i.kind === "frame" || i.kind === "table") && !selected.some((i) => i.kind === "drawing" || isIconItem(i)) &&
            Object.entries(PALETTE).map(([name, hex]) => (
              <button key={name} className="b-swatch" style={{ background: hex }} aria-label={`Colour ${name}`} onClick={() => update(sel, { color: name })} />
            ))}
          {one?.kind === "shape" && !isIconItem(one) && (
            <>
              <span className="b-sep" />
              <button className="btn icon sm ghost" aria-label="Rectangle" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "rect" } }))}>
                <Square />
              </button>
              <button className="btn icon sm ghost" aria-label="Ellipse" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "ellipse" } }))}>
                <Circle />
              </button>
              <button className="btn icon sm ghost" aria-label="Diamond" onClick={() => update(sel, (i) => ({ style: { ...i.style, shape: "diamond" } }))}>
                <Diamond />
              </button>
            </>
          )}
          <ShapeSelectionControls board={board} selected={selected} />
          {selected.some((i) => i.kind === "sticky" || i.kind === "text" || i.kind === "shape") && (
            <>
              <span className="b-sep" />
              <MoreText open={more} onClick={() => setMore(!more)} />
            </>
          )}
          <GrowToFit items={selected} onGrow={(g) => update(sel, (i) => (g.has(i.id) ? { h: g.get(i.id)! } : {}))} />
          {one?.kind === "table" && (
            <>
              <span className="b-sep" />
              <span className="b-table-ops" onMouseDown={(e) => e.preventDefault()}>
                <button className="btn sm ghost" aria-label="Add row" onClick={() => tableOp(one.id, 1, 0)}>
                  <Plus /> Row
                </button>
                <button className="btn sm ghost" aria-label="Add column" onClick={() => tableOp(one.id, 0, 1)}>
                  <Plus /> Column
                </button>
                <button className="btn sm ghost" aria-label="Remove row" onClick={() => tableOp(one.id, -1, 0)}>
                  <Minus /> Row
                </button>
                <button className="btn sm ghost" aria-label="Remove column" onClick={() => tableOp(one.id, 0, -1)}>
                  <Minus /> Column
                </button>
                <button className={cx("btn sm ghost", one.style.header !== false && "on")} aria-label="Header row" aria-pressed={one.style.header !== false} onClick={() => toggleHeader(one.id)}>
                  Header row
                </button>
              </span>
            </>
          )}
          {one && isBox(one) && links.some((c) => c.from_id === one.id) && (
            <button className="btn icon sm ghost" aria-label="Mind map layout" title="Mind map layout: arrange what hangs from this item as a tree (Tab adds a child, Enter a sibling)" onClick={() => mindLayout(one.id)}>
              <Network />
            </button>
          )}
          {one && isKanbanColumn(one) && (
            <button className="btn sm ghost" aria-label="Add column" title="Add a column to the right of this board's last one" onClick={() => addColumn(one)}>
              <Plus /> Column
            </button>
          )}
          {!inShareView && one?.kind === "image" && reading?.available && (
            <button className="btn icon sm ghost" aria-label="Read the words in this picture" title="Read the words in this picture, so that search finds it" onClick={() => void readWords("boards", one.text)}>
              <ScanText />
            </button>
          )}
          {!inShareView && one && one.kind !== "connector" && (
            <button className="btn icon sm ghost" aria-label="Add comment" title="Add a comment (your own review note) to this item" onClick={() => addComment(one)}>
              <MessageSquare />
            </button>
          )}
          {arrows.length > 0 && <ArrowControls arrows={arrows} onStyle={(patch) => update(sel, (i) => ({ style: { ...i.style, ...patch } }))} />}
          {selected.length === 2 && selected.every(isBox) && (
            <button className="btn sm ghost" title="An arrow from the item selected first to the other one" onClick={connectSelected}>
              <ArrowUpRight /> Connect
            </button>
          )}
          {selected.filter(isBox).length >= 2 && (
            <>
              <span className="b-sep" />
              {(
                [
                  ["left", "Align left", AlignStartVertical],
                  ["hcenter", "Align centres horizontally", AlignCenterVertical],
                  ["right", "Align right", AlignEndVertical],
                  ["top", "Align top", AlignStartHorizontal],
                  ["vcenter", "Align middles vertically", AlignCenterHorizontal],
                  ["bottom", "Align bottom", AlignEndHorizontal],
                ] as const
              ).map(([edge, label, Icon]) => (
                <button key={edge} className="btn icon sm ghost" aria-label={label} title={label} onClick={() => arrange(align(selected, edge))}>
                  <Icon />
                </button>
              ))}
              {selected.filter(isBox).length >= 3 && (
                <>
                  <button className="btn icon sm ghost" aria-label="Distribute horizontally" title="Equal gaps, left to right" onClick={() => arrange(distribute(selected, "x"))}>
                    <AlignHorizontalSpaceAround />
                  </button>
                  <button className="btn icon sm ghost" aria-label="Distribute vertically" title="Equal gaps, top to bottom" onClick={() => arrange(distribute(selected, "y"))}>
                    <AlignVerticalSpaceAround />
                  </button>
                </>
              )}
              <button className="btn icon sm ghost" aria-label="Tidy into a grid" title="Tidy into a grid" onClick={() => arrange(tidy(selected), "tidy")}>
                <LayoutGrid />
              </button>
            </>
          )}
          {smart && fitArrows(items, sel) && (
            <button className="btn sm ghost" title="Sides that face each other, around items, spread evenly. Shown first, then you apply it." onMouseDown={(e) => e.preventDefault()} onClick={fitSelected}>
              <Waypoints /> Fit arrows
            </button>
          )}
          {smart && canTidy(items, sel) && (
            <button className="btn sm ghost" title="Line up, space, size and fit the arrows of what is selected. Shown first, then you apply it." onMouseDown={(e) => e.preventDefault()} onClick={tidySelected}>
              <Wand2 /> Tidy drawing
            </button>
          )}
          <span className="b-sep" />
          <GroupButtons items={items} sel={sel} onGroup={groupSelected} onUngroup={ungroupSelected} />
          <button
            className="btn icon sm ghost"
            aria-label={selected.every(isPinned) ? "Unpin" : "Pin in place"}
            title={selected.every(isPinned) ? "Unpin: can be moved, resized and deleted again" : "Pin in place: can't be moved, resized or deleted by accident"}
            onClick={() => {
              const pin = !selected.every(isPinned);
              update(sel, (i) => ({ style: { ...i.style, pinned: pin || undefined } }));
            }}
          >
            {selected.every(isPinned) ? <PinOff /> : <Pin />}
          </button>
          <button className="btn icon sm ghost" aria-label="Bring to front" onClick={() => update(sel, { z: topZ() })}>
            <BringToFront />
          </button>
          <button className="btn icon sm ghost" aria-label="Send to back" onClick={() => update(sel, (i) => ({ z: Math.min(...items.map((x) => x.z)) - (i.kind === "frame" ? 2 : 1) }))}>
            <SendToBack />
          </button>
          <button className="btn icon sm ghost" aria-label="Duplicate" onClick={() => duplicate(withArrowsBetween(selected, items))}>
            <Copy />
          </button>
          <button
            className="btn icon sm ghost"
            aria-label="More actions"
            aria-haspopup="menu"
            title="More: copy as picture and the rest of the right-click menu"
            onClick={(e) => {
              const r = e.currentTarget.getBoundingClientRect();
              setMenu({ x: r.left, y: r.bottom + 4 });
            }}
          >
            <MoreHorizontal />
          </button>
          <button className="btn icon sm ghost danger" aria-label="Delete selection" onClick={removeSelection}>
            <Trash2 />
          </button>
        </div>
      )}
    </>
  );
}
