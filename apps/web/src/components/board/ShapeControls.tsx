/** Choosing a shape: beside the Shape tool, and for selected shapes; icons with it. */
import { Shapes, Smile } from "lucide-react";
import { useState } from "react";
import type { BoardItem } from "../../lib/board";
import { LINE_COLORS } from "../../lib/boardArrows";
import { ALL_SHAPES, isIconItem, lastShape, MORE_SHAPES, outlinePaths, setLastShape, type ShapeName, isMoreShape } from "../../lib/boardShapes";
import { growToFit } from "../../lib/boardText";
import { type BarItem, BarMenu } from "./BarMenu";
import { pickIcon } from "./IconPicker";
import type { LoadedBoard } from "./types";

/** A shape in miniature. */
function Mini({ shape }: { shape: ShapeName }) {
  return (
    <svg className="b-shape-mini" viewBox="-1 -1 22 18" aria-hidden>
      {isMoreShape(shape) ? (
        <path d={Object.values(outlinePaths(shape, 20, 16)).join("")} />
      ) : shape === "ellipse" ? (
        <ellipse cx="10" cy="8" rx="10" ry="8" />
      ) : shape === "diamond" ? (
        <path d="M10 0L20 8L10 16L0 8Z" />
      ) : (
        <rect width="20" height="16" rx="3" />
      )}
    </svg>
  );
}

/** One button under the Shape tool while it is in use: which shape the next click places. */
export function ShapeToolMenu({ board }: { board: LoadedBoard }) {
  const [open, setOpen] = useState(false);
  const [now, setNow] = useState(lastShape);
  const items: BarItem[] = [
    ...ALL_SHAPES.map(([id, label]) => ({ label, icon: <Mini shape={id} />, checked: now === id, run: () => (setLastShape(id), setNow(id)) })),
    { label: "Icon…", icon: <Smile />, apart: true, run: () => pickIcon({ board: board.boardId }) },
  ];
  return (
    <BarMenu menu="Shapes" side className="btn icon ghost b-shape-pick" aria-label="Choose shape" title="Choose the shape, or an icon" open={open} setOpen={setOpen} items={items}>
      <Mini shape={now} />
    </BarMenu>
  );
}

/** In the toolbar above selected shapes: the other shapes, and the icon inside; for icons their colour. */
export function ShapeSelectionControls({ board, selected }: { board: LoadedBoard; selected: BoardItem[] }) {
  const [open, setOpen] = useState(false);
  if (!selected.length || !selected.every((i) => i.kind === "shape")) return null;
  const ids = selected.map((i) => i.id);
  const icons = selected.every(isIconItem);
  const one = selected.length === 1 ? selected[0]! : null;
  const change = (shape: ShapeName) =>
    board.update(ids, (i) => {
      const next = { ...i, style: { ...i.style, shape } };
      const grown = i.text.trim() ? growToFit(next) : null; // nothing is cut off: it gets taller when the words need it
      return { style: next.style, ...grown };
    });
  return (
    <>
      {!icons && (
        <BarMenu
          menu="More shapes"
          className="btn icon sm ghost"
          aria-label="More shapes"
          title="More shapes: database, cloud, person…"
          open={open}
          setOpen={setOpen}
          items={MORE_SHAPES.map(([id, label]) => ({ label, icon: <Mini shape={id} />, checked: one?.style.shape === id, run: () => change(id) }))}
        >
          <Shapes />
        </BarMenu>
      )}
      <button className="btn icon sm ghost" aria-label={icons ? "Change icon" : "Icon in the shape"} title={icons ? "Change the icon" : "A small icon inside the shape"} onClick={() => pickIcon({ board: board.boardId, ids })}>
        <Smile />
      </button>
      {(icons || selected.some((i) => i.style.icon)) && (
        <>
          <button className="b-swatch ink" aria-label="Icon colour ink" onClick={() => board.update(ids, (i) => ({ style: { ...i.style, lineColor: undefined } }))} />
          {Object.entries(LINE_COLORS).map(([name, hex]) => (
            <button key={name} className="b-swatch" style={{ background: hex }} aria-label={`Icon colour ${name}`} onClick={() => board.update(ids, (i) => ({ style: { ...i.style, lineColor: name } }))} />
          ))}
        </>
      )}
    </>
  );
}
