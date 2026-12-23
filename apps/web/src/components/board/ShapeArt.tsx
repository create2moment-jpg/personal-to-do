/** How the new shapes and the icons are drawn on the canvas. */
import { createElement } from "react";
import type { BoardItem } from "../../lib/board";
import { LINE_COLORS } from "../../lib/boardArrows";
import { useIcons } from "../../lib/boardIcons";
import { iconPlace, moreShapeOf, outlinePaths } from "../../lib/boardShapes";

/** The outline of a shape CSS cannot draw, behind its words; and the icon of an item that has one. */
export function ShapeArt({ item, editing }: { item: BoardItem; /** Room is left for the words while they are typed. */ editing: boolean }) {
  const shape = moreShapeOf(item);
  const place = iconPlace(editing ? { ...item, text: "…" } : item);
  const icons = useIcons(!!place);
  if (!shape && !place) return null;
  const paths = shape && outlinePaths(shape, item.w, item.h);
  const node = place && typeof item.style.icon === "string" ? icons?.get(item.style.icon) : undefined;
  const own = LINE_COLORS[item.style.lineColor ?? ""];
  return (
    <svg className={paths ? "b-shape-art" : "b-shape-art flat"} width={item.w} height={item.h} aria-hidden>
      {paths && <path className="face" d={paths.d} />}
      {paths?.over && <path className="over" d={paths.over} />}
      {place && node && (
        <g className="b-icon" data-icon={item.style.icon} transform={`translate(${place.x} ${place.y}) scale(${place.size / 24})`} style={own ? { stroke: own } : undefined}>
          {node.map(([tag, attrs], k) => createElement(tag, { ...attrs, key: k }))}
        </g>
      )}
    </svg>
  );
}
