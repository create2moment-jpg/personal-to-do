import { AlignCenterHorizontal, ArrowUpRight, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, BringToFront, Circle, Copy, Diamond, LayoutGrid, MessageSquare, Minus, Network, Pin, PinOff, Plus, SendToBack, Square, Trash2 } from "lucide-react";
import { align, bounds, distribute, hasFormat, isBox, isKanbanColumn, isPinned, PALETTE, tidy } from "../../lib/board";
import { arrowShape } from "../../lib/boardArrows";
import { withArrowsBetween } from "../../lib/boardCopy";
import { cx } from "../../lib/util";
import { GrowToFit } from "../boardFit";
import { ArrowControls } from "./ArrowControls";
import { TurnIntoButton } from "./outcome/TurnInto";
import { FormatControls, formatEditor, formatItems } from "./FormatControls";
import { GroupButtons } from "./GroupControls";
import { useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** The toolbar above the selection. */
export function SelectionToolbar({ board }: { board: LoadedBoard }) {
  const {
    items, sel, editing, drag, voting, liveView, vp, update, removeSelection, addComment, arrange, connectSelected, groupSelected, ungroupSelected, mindLayout, addColumn, topZ, tableOp, toggleHeader, duplicate, stage,
  } = board;
  const links = items.filter((i) => i.kind === "connector");
  const selected = items.filter((i) => sel.has(i.id));
  const arrows = selected.length > 0 && selected.every((i) => i.kind === "connector") ? selected : [];
  const byId = new Map(items.map((i) => [i.id, i]));
  const ends = arrows.flatMap((c) => arrowShape(c, byId) ?? []).flatMap((s) => [s.from, s.to]);
  const selBox = arrows.length ? (ends.length ? { x: Math.min(...ends.map((p) => p.x)), y: Math.min(...ends.map((p) => p.y)) } : null) : bounds(selected);
  const one = selected.length === 1 ? selected[0]! : null;
  const at = (v: typeof vp) => ({ left: selBox ? Math.max(8, selBox.x * v.zoom + v.x) : 0, top: selBox ? Math.max(8, selBox.y * v.zoom + v.y - 52) : 0 });
  const edited = editing ? byId.get(editing) : undefined;
  const text = edited && hasFormat(edited) ? edited : null;
  /** Above the text that is being edited, or below it when there is no room. */
  const atText = (v: typeof vp) => {
    const top = text ? text.y * v.zoom + v.y - 52 : 0;
    return { left: text ? Math.max(8, text.x * v.zoom + v.x) : 0, top: text && top < 8 ? Math.max(8, (text.y + text.h) * v.zoom + v.y + 26) : top };
  };
  const textBar = useFollowView<HTMLDivElement>(liveView, atText);
  const bar = useFollowView<HTMLDivElement>(liveView, at);
  return (
    <>
      {text && (
        <div
          ref={textBar}
          className="b-toolbar b-text-bar"
          role="toolbar"
          aria-label="Text format"
          style={atText(vp)}
          onPointerDown={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.preventDefault()} // the text box keeps the focus
        >
          <FormatControls
            items={[text]}
            onFormat={(op) => {
              const el = stage.current?.querySelector<HTMLTextAreaElement>(".b-editor");
              if (el) formatEditor(el, op);
            }}
            onStyle={(patch) => update([text.id], patch)}
          />
        </div>
      )}
      {selBox && !drag && !editing && !voting && (
        <div ref={bar} className="b-toolbar" role="toolbar" aria-label="Selection" style={at(vp)} onPointerDown={(e) => e.stopPropagation()}>
          <TurnIntoButton board={board} />
          {selected.some((i) => i.kind === "sticky" || i.kind === "shape" || i.kind === "frame" || i.kind === "table") && !selected.some((i) => i.kind === "drawing") &&
            Object.entries(PALETTE).map(([name, hex]) => (
              <button key={name} className="b-swatch" style={{ background: hex }} aria-label={`Colour ${name}`} onClick={() => update(sel, { color: name })} />
            ))}
          {one?.kind === "shape" && (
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
          {selected.some((i) => i.kind === "sticky" || i.kind === "text" || i.kind === "shape") && (
            <>
              <span className="b-sep" />
              {(["s", "m", "l"] as const).map((s) => (
                <button key={s} className="btn sm ghost" aria-label={`Text size ${s}`} onClick={() => update(sel, (i) => ({ style: { ...i.style, size: s } }))}>
                  {s.toUpperCase()}
                </button>
              ))}
              <FormatControls items={selected} onFormat={(op) => update(sel, formatItems(op, selected))} onStyle={(patch) => update(sel, patch)} />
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
          {one && one.kind !== "connector" && (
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
              <button className="btn icon sm ghost" aria-label="Tidy into a grid" title="Tidy into a grid" onClick={() => arrange(tidy(selected))}>
                <LayoutGrid />
              </button>
            </>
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
          <button className="btn icon sm ghost danger" aria-label="Delete selection" onClick={removeSelection}>
            <Trash2 />
          </button>
        </div>
      )}
    </>
  );
}
