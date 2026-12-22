import type { BoardItem } from "../../lib/board";
import { HANDLES } from "../../lib/boardGuides";

/** Handles on the sides and corners of the selected item: the corners can be seen, a side is pulled anywhere along its edge. They keep
 *  their size on the screen, and lie over the items, so nothing covers them. */
export function ResizeHandles({ item, zoom }: { item: BoardItem; zoom: number }) {
  const { x, y, w, h } = item;
  const small = Math.min(w, h) * zoom < 28; // no room: only the bottom right corner, so the item can still be picked up
  const side = 8 / zoom;
  const corner = 12 / zoom;
  return (
    <>
      {(small ? (["se"] as const) : HANDLES).map((s) => {
        const flat = s === "n" || s === "s";
        const tall = s === "e" || s === "w";
        const [cx, cy] = [s.includes("e") ? x + w : x, s.includes("s") ? y + h : y];
        const place = flat
          ? { left: x, top: cy - side / 2, width: w, height: side }
          : tall
            ? { left: cx - side / 2, top: y, width: side, height: h }
            : { left: cx - corner / 2, top: cy - corner / 2, width: corner, height: corner, borderWidth: 2 / zoom, borderRadius: 3 / zoom };
        return <span key={s} data-resize={item.id} data-side={s} className={flat || tall ? "b-resize" : "b-resize corner"} style={place} />;
      })}
    </>
  );
}
