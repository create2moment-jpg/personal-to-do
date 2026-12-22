import { ListTodo, Pin, StickyNote } from "lucide-react";
import { useRef } from "react";
import { type BoardItem, cardsIn, center, commentAnchor, commentsOf, edgePoint, fill, isBox, isKanbanColumn, isPinned } from "../../lib/board";
import { focusable, itemLabel, stopLabel } from "../../lib/boardKeys";
import { cx } from "../../lib/util";
import { CommentPin, VoteBadge } from "../boardComments";
import { FittedText } from "../boardFit";
import { TableBody } from "../boardTable";
import { BoardImage } from "./BoardImage";
import { Editor } from "./Editor";
import { isStale, useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** What is on the board, drawn in board coordinates: frames, arrows, items, comment pins. */
export function BoardItems({ board }: { board: LoadedBoard }) {
  const {
    items, refs, sel, selRef, setSel, editing, cell, cellDraft, editDraft, drag, penColor, openComment, setOpenComment, liveView, vp, commitText, endCell,
  } = board;
  const byId = new Map(items.map((i) => [i.id, i]));
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.z - b.z);
  const boxes = items.filter((i) => i.kind !== "frame" && isBox(i)).sort((a, b) => a.z - b.z);
  const links = items.filter((i) => i.kind === "connector");
  const selected = items.filter((i) => sel.has(i.id));
  const comments = commentsOf(items);
  const rovingId = sel.size === 1 ? [...sel][0]! : (focusable(items)[0]?.id ?? "");
  /** Props that make an item a keyboard stop with a spoken name. */
  const itemA11y = (i: BoardItem) => ({
    tabIndex: rovingId === i.id ? 0 : -1,
    role: "group" as const,
    "aria-roledescription": "board item",
    "aria-label": itemLabel(i, refs),
    "aria-describedby": "board-kbd-hint",
    onFocus: (e: React.FocusEvent) => {
      if (e.target === e.currentTarget && !selRef.current.has(i.id)) setSel(new Set([i.id]));
    },
  });
  const placed = (v: typeof vp) => ({ transform: `translate(${v.x}px, ${v.y}px) scale(${v.zoom})` });
  // while the view moves the browser scales the picture it has (fast); at rest the text is drawn again at its real size (sharp)
  const drawn = useRef(vp.zoom);
  const world = useFollowView<HTMLDivElement>(liveView, (v, moving) => {
    const fresh = !moving || isStale(drawn.current, v.zoom);
    if (fresh) drawn.current = v.zoom;
    return { ...placed(v), willChange: fresh ? "" : "transform" };
  });
  return (
    <div ref={world} className="board-world" style={placed(vp)}>
      {frames.map((f) => (
        <div key={f.id} data-item={f.id} {...itemA11y(f)} className={cx("b-frame", isKanbanColumn(f) && "kanban", sel.has(f.id) && "sel")} style={{ left: f.x, top: f.y, width: f.w, height: f.h, ["--tint" as string]: fill(f.color, "gray") }}>
          <div className="b-frame-title">{editing === f.id ? <Editor item={f} onDone={(t) => commitText(f.id, t)} onDraft={(t) => (editDraft.current = { id: f.id, text: t })} single /> : <>{f.text || "Frame"}{isKanbanColumn(f) && ` · ${cardsIn(f, items).length}`}</>}</div>
          {sel.has(f.id) && !isPinned(f) && <span data-resize={f.id} className="b-resize" />}
          {isPinned(f) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
        </div>
      ))}
      <svg className="b-links" aria-hidden>
        <defs>
          <marker id="b-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
        </defs>
        {links.map((c) => {
          const a = byId.get(c.from_id ?? "");
          const b = byId.get(c.to_id ?? "");
          if (!a || !b) return null;
          const p = edgePoint(a, center(b).x, center(b).y);
          const q = edgePoint(b, center(a).x, center(a).y);
          return (
            <g
              key={c.id}
              data-item={c.id}
              className={cx("b-link", sel.has(c.id) && "sel")}
              tabIndex={-1}
              role="group"
              aria-roledescription="board item"
              aria-label={stopLabel(c, items, refs)}
              aria-describedby="board-kbd-hint"
              onFocus={(e) => e.target === e.currentTarget && !selRef.current.has(c.id) && setSel(new Set([c.id]))}
            >
              <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} className="hit" />
              <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} markerEnd={c.style.end === "none" ? undefined : "url(#b-arrow)"} />
              {c.text && editing !== c.id && (
                <text x={(p.x + q.x) / 2} y={(p.y + q.y) / 2 - 6} textAnchor="middle">
                  {c.text}
                </text>
              )}
            </g>
          );
        })}
        {drag?.mode === "pen" && <polyline className="b-pen-draft" points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} style={{ stroke: penColor }} />}
        {drag?.mode === "link" && byId.get(drag.from) && <line className="b-link-draft" x1={center(byId.get(drag.from)!).x} y1={center(byId.get(drag.from)!).y} x2={drag.now.x} y2={drag.now.y} />}
      </svg>
      {links
        .filter((c) => editing === c.id)
        .map((c) => {
          const a = byId.get(c.from_id ?? "")!;
          const b = byId.get(c.to_id ?? "")!;
          return (
            <div key={c.id} className="b-link-edit" style={{ left: (center(a).x + center(b).x) / 2 - 80, top: (center(a).y + center(b).y) / 2 - 18 }}>
              <Editor item={c} single onDone={(t) => commitText(c.id, t)} onDraft={(t) => (editDraft.current = { id: c.id, text: t })} />
            </div>
          );
        })}
      {boxes.map((i) => {
        const r = i.kind === "card" ? refs[`${i.ref_type}:${i.ref_id}`] : undefined;
        return (
          <div
            key={i.id}
            data-item={i.id}
            {...itemA11y(i)}
            className={cx("b-item", `b-${i.kind}`, i.kind === "shape" && `shape-${i.style.shape ?? "rect"}`, `size-${i.style.size ?? "m"}`, sel.has(i.id) && "sel", r?.missing && "missing")}
            style={{ left: i.x, top: i.y, width: i.w, height: i.h, zIndex: 2, ["--fill" as string]: fill(i.color, i.kind === "shape" ? "white" : i.kind === "table" ? "gray" : "yellow") }}
          >
            {i.kind === "drawing" ? (
              <svg className="b-draw" viewBox={`0 0 ${i.style.vw || i.w} ${i.style.vh || i.h}`} preserveAspectRatio="none" aria-hidden>
                <polyline points={i.text.replace(/ /g, " ")} style={{ stroke: i.color ?? "#3b3b45", strokeWidth: i.style.stroke ?? 3 }} vectorEffect="non-scaling-stroke" />
              </svg>
            ) : i.kind === "image" ? (
              <BoardImage name={i.text} />
            ) : i.kind === "card" ? (
              <div className="b-card-body">
                <span className="b-card-kind">
                  {i.ref_type === "task" ? <ListTodo size={12} /> : <StickyNote size={12} />} {i.ref_type === "task" ? `Task · ${r?.status?.replace("_", " ") ?? ""}` : "Note"}
                </span>
                <strong className={cx(r?.status === "done" && "done")}>{r?.title ?? "…"}</strong>
                {r?.excerpt && <span className="b-card-excerpt">{r.excerpt}</span>}
              </div>
            ) : i.kind === "table" ? (
              <TableBody item={i} cell={cell} onDraft={(t) => (cellDraft.current = t)} onDone={(r, c, t, m) => endCell(i.id, r, c, t, m)} />
            ) : editing === i.id ? (
              <Editor item={i} onDone={(t) => commitText(i.id, t)} onDraft={(t) => (editDraft.current = { id: i.id, text: t })} />
            ) : (
              <FittedText item={i} />
            )}
            {sel.has(i.id) && selected.length === 1 && !isPinned(i) && <span data-resize={i.id} className="b-resize" />}
            {isPinned(i) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
            <VoteBadge item={i} />
          </div>
        );
      })}
      {comments.map((c) => (
        <CommentPin key={c.id} comment={c} at={commentAnchor(c, items)} open={openComment === c.id} onOpen={() => setOpenComment(openComment === c.id ? null : c.id)} />
      ))}
      {drag?.mode === "marquee" && (
        <div className="b-marquee" style={{ left: Math.min(drag.start.x, drag.now.x), top: Math.min(drag.start.y, drag.now.y), width: Math.abs(drag.now.x - drag.start.x), height: Math.abs(drag.now.y - drag.start.y) }} />
      )}
    </div>
  );
}
