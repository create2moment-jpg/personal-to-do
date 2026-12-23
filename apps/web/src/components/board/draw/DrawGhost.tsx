import { arrowShape } from "../../../lib/boardArrows";
import { type BoardItem, fill, isBox } from "../../../lib/board";
import { fitItemText, LINE_HEIGHT } from "../../../lib/boardText";
import { moreShapeOf, outlinePaths } from "../../../lib/boardShapes";
import { useDrawState } from "./store";

/** The outline of a box of this shape. */
function Outline({ item, grow = 0, ...paint }: { item: BoardItem; grow?: number; className: string; style?: React.CSSProperties }) {
  const [x, y, w, h] = [item.x - grow, item.y - grow, item.w + 2 * grow, item.h + 2 * grow];
  const more = moreShapeOf(item);
  if (more) return <path {...paint} d={outlinePaths(more, w, h, x, y).d} />;
  if (item.kind === "shape" && item.style.shape === "diamond") return <path {...paint} d={`M${x + w / 2},${y} L${x + w},${y + h / 2} L${x + w / 2},${y + h} L${x},${y + h / 2} Z`} />;
  if (item.kind === "shape" && item.style.shape === "ellipse") return <ellipse {...paint} cx={x + w / 2} cy={y + h / 2} rx={w / 2} ry={h / 2} />;
  return <rect {...paint} x={x} y={y} width={w} height={h} rx={8} />;
}

/** A box as it will be: its shape, colour and words. */
function GhostBox({ item, kind }: { item: BoardItem; kind: "new" | "changed" }) {
  const fit = fitItemText(item);
  const lh = fit.size * LINE_HEIGHT;
  const top = item.y + item.h / 2 - ((fit.shown - 1) * lh) / 2;
  return (
    <g className={`b-draw-ghost-box ${kind}`}>
      <Outline item={item} className="face" style={{ ["--fill" as string]: fill(item.color, "white") }} />
      {fit.lines.slice(0, fit.shown).map((line, n) => (
        <text key={n} x={item.x + item.w / 2} y={top + n * lh} style={{ fontSize: fit.size }}>
          {line}
        </text>
      ))}
    </g>
  );
}

/** The preview of a drawing on the canvas: what is new, what changes and what goes. Nothing of it can be touched. */
export function DrawGhost({ boardId, items }: { boardId: string; items: BoardItem[] }) {
  const { open, ghost } = useDrawState(boardId);
  if (!open || !ghost) return null;
  const next = new Map(ghost.items.map((i) => [i.id, i]));
  const now = new Map(items.map((i) => [i.id, i]));
  const arrow = (c: BoardItem, byId: ReadonlyMap<string, BoardItem>, kind: "new" | "gone") => {
    const s = arrowShape(c, byId);
    if (!s) return null;
    return (
      <g key={`${kind}${c.id}`} className={`b-draw-ghost-arrow ${kind}`}>
        <path d={s.d} markerEnd={c.style.end !== "none" ? `url(#b-draw-ghost-head-${kind})` : undefined} strokeDasharray={c.style.line === "dashed" ? "8 6" : undefined} />
        {c.text && kind === "new" && (
          <text x={s.mid.x} y={s.mid.y - 6}>
            {c.text}
          </text>
        )}
      </g>
    );
  };
  const fresh = [...ghost.added, ...ghost.changed];
  return (
    <svg className="b-draw-ghost" aria-hidden data-testid="draw-preview">
      <defs>
        {(["new", "gone"] as const).map((k) => (
          <marker key={k} id={`b-draw-ghost-head-${k}`} className={k} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
        ))}
      </defs>
      {ghost.removed.map((c) => (c.kind === "connector" ? arrow(now.get(c.id) ?? c, now, "gone") : null))}
      {fresh.map((c) => (c.kind === "connector" ? arrow(c, next, "new") : null))}
      {ghost.removed.filter(isBox).map((i) => (
        <g key={i.id} className="b-draw-ghost-gone">
          <Outline item={i} grow={4} className="face" />
          <path d={`M${i.x},${i.y} L${i.x + i.w},${i.y + i.h} M${i.x + i.w},${i.y} L${i.x},${i.y + i.h}`} />
        </g>
      ))}
      {ghost.added.filter(isBox).map((i) => (
        <GhostBox key={i.id} item={i} kind="new" />
      ))}
      {ghost.changed.filter(isBox).map((i) => (
        <GhostBox key={i.id} item={i} kind="changed" />
      ))}
    </svg>
  );
}
