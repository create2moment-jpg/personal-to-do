import { ListTodo, Pin, StickyNote } from "lucide-react";
import type { Drag } from "./tools";
import { type CSSProperties, useRef } from "react";
import { alignOf, type BoardItem, cardsIn, commentAnchor, commentsOf, fill, isBox, isKanbanColumn, isPinned, valignNow, fontOf, sizeOf, defaultValign, hasFormat, type Box, visibleBox } from "../../lib/board";
import { isColor } from "../../lib/textFormat";
import { inShareView } from "../../lib/shareView";
import { arrowLook, arrowHeads, arrowShape, moveEnd, newArrow } from "../../lib/boardArrows";
import { tick } from "../../lib/boardFormat";
import { focusable, itemLabel, stopLabel } from "../../lib/boardKeys";
import { textRoom } from "../../lib/boardShapes";
import { notYet } from "../../lib/boardSteps";
import { reducedMotion } from "../../lib/motion";
import { cx } from "../../lib/util";
import { CommentPin, VoteBadge } from "../boardComments";
import { FittedText } from "../boardFit";
import { TableBody } from "../boardTable";
import { BoardImage } from "./BoardImage";
import { DrawGhost } from "./draw/DrawGhost";
import { Editor } from "./Editor";
import { MadeLink } from "./outcome/MadeLink";
import { GroupOutlines } from "./GroupControls";
import { QuickDots } from "./QuickDots";
import { ResizeHandles } from "./ResizeHandles";
import { ShapeArt } from "./ShapeArt";
import { replacedArrows, SmartGhost } from "./SmartDrawing";
import { StepsLayer } from "./steps/Steps";
import { isStale, useFollowView } from "./useLiveView";
import type { LoadedBoard } from "./types";

/** An equal gap: a line across it, with an end on each side. */
function GapHint({ x1, y1, x2, y2, tick: t }: { x1: number; y1: number; x2: number; y2: number; tick: number }) {
  const flat = y1 === y2;
  return <path className="b-gap" d={`M${x1},${y1} L${x2},${y2} ${[[x1, y1], [x2, y2]].map(([x, y]) => (flat ? `M${x},${y! - t} v${2 * t}` : `M${x! - t},${y} h${2 * t}`)).join(" ")}`} />;
}

/** Font, colour and place of an item's text, for reading and for editing it; nothing for what was never changed. */
function textStyle(i: BoardItem): CSSProperties | undefined {
  if (!hasFormat(i)) return undefined;
  const font = fontOf(i);
  const v = valignNow(i);
  return {
    ...(font && { fontFamily: `var(--tf-font-${font})` }),
    ...(isColor(i.style.textColor) && { ["--ink" as string]: `var(--tf-${i.style.textColor})` }),
    ...(alignOf(i) && { ["--text-at" as string]: alignOf(i) }),
    ...(v !== defaultValign(i) && { alignItems: v === "top" ? "flex-start" : v === "bottom" ? "flex-end" : "center" }),
  };
}

/** The padding that puts the words of a shape where its room for them is. */
function roomStyle(i: BoardItem): CSSProperties | undefined {
  const r = textRoom(i);
  return r ? { padding: `${r.y}px ${Math.max(0, i.w - r.x - r.w)}px ${Math.max(0, i.h - r.y - r.h)}px ${r.x}px` } : undefined;
}

/** What is on the board, drawn in board coordinates: frames, arrows, items, comment pins. */
export function BoardItems({ board }: { board: LoadedBoard }) {
  const {
    items, refs, sel, selRef, setSel, editing, voting, cell, cellDraft, editDraft, drag, penColor, smart, proposal, openComment, setOpenComment, guides, liveView, screen, vp, commitText, endCell, tool, presenting, show, slideList, update,
  } = board;
  /** A box in a text is ticked: only while the board is being edited with the arrow tool. */
  const onTick = tool === "select" && !voting && presenting === null ? (id: string, at: number) => update([id], (i) => ({ text: tick(i.text, at) })) : undefined;
  const byId = new Map(items.map((i) => [i.id, i]));
  // presenting step by step: what has not come yet is not in the page at all (and neither are comments)
  const steps = show && notYet(items, slideList.map((s) => s.id), show.slide, show.step);
  const drawnItems = steps ? items.filter((i) => !steps.hidden.has(i.id) && i.kind !== "comment") : items;
  const calm = !!show && reducedMotion();
  const coming = (id: string) => !calm && !!show?.came && steps!.fresh.has(id);
  const frames = drawnItems.filter((i) => i.kind === "frame").sort((a, b) => a.z - b.z);
  const boxes = drawnItems.filter((i) => i.kind !== "frame" && isBox(i)).sort((a, b) => a.z - b.z);
  const links = drawnItems.filter((i) => i.kind === "connector");
  /** Arrows a preview would draw otherwise: shown faint meanwhile. */
  const replaced = proposal && replacedArrows(items, proposal);
  const selected = items.filter((i) => sel.has(i.id));
  /** An arrow as it is drawn now (one end may be on its way to somewhere else). */
  const shown = (c: BoardItem) => (drag?.mode === "end" && drag.id === c.id ? moveEnd(c, drag.end, drag.over ?? drag.now) : c);
  /** The arrow being drawn; with smart drawing on it is shown as it will be fitted. */
  const draftArrow = (from: Parameters<typeof newArrow>[0], to: Parameters<typeof newArrow>[1]) => {
    const c = newArrow(from, to, 0);
    return smart ? { ...c, style: { ...c.style, fit: 1 } } : c;
  };
  const draft = drag?.mode === "link" && (!drag.side || drag.now !== drag.start) ? arrowShape(draftArrow(drag.from, drag.over ?? drag.now), byId) : null;
  const target = drag?.mode === "link" || drag?.mode === "end" ? drag.over : null;
  const targetBox = target ? byId.get(target) : undefined;
  const comments = inShareView ? [] : commentsOf(drawnItems); // review notes are the person's own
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
          <div className="b-frame-title">{editing === f.id ? <Editor item={f} onDone={(t) => commitText(f.id, t)} onDraft={(t) => (editDraft.current = { id: f.id, text: t })} single /> : <>{f.text || "Frame"}{isKanbanColumn(f) && ` · ${cardsIn(f, drawnItems).length}`}</>}</div>
          {isPinned(f) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
          {!inShareView && <MadeLink item={f} refs={refs} selected={sel.has(f.id)} />}
        </div>
      ))}
      <svg className="b-links" aria-hidden>
        <defs>
          {proposal && (
            <marker id="b-arrow-ghost" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" style={{ fill: "var(--accent)" }} />
            </marker>
          )}
          <marker id="b-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" />
          </marker>
          {arrowHeads(links).map(({ key, color, scale }) => (
            <marker key={key} id={`b-arrow-${key}`} viewBox="0 0 10 10" refX="9" refY="5" markerWidth={7 * scale} markerHeight={7 * scale} orient="auto-start-reverse">
              <path d="M0,0 L10,5 L0,10 z" style={{ fill: color ?? undefined }} />
            </marker>
          ))}
        </defs>
        {links.map((c) => {
          const s = arrowShape(shown(c), byId);
          if (!s) return null;
          const look = arrowLook(c);
          const head = `url(#b-arrow${look.key && `-${look.key}`})`;
          const paint = { markerStart: look.start ? head : undefined, markerEnd: look.end ? head : undefined, strokeDasharray: look.dash };
          const ends = { x1: s.from.x, y1: s.from.y, x2: s.to.x, y2: s.to.y };
          return (
            <g
              key={c.id}
              data-item={c.id}
              className={cx("b-link", sel.has(c.id) && "sel", look.color && "own", replaced?.has(c.id) && "was", coming(c.id) && "b-come")}
              style={look.color || look.width !== 2 ? ({ "--ln": look.color ?? undefined, "--ln-w": look.width } as CSSProperties) : undefined}
              tabIndex={-1}
              role="group"
              aria-roledescription="board item"
              aria-label={stopLabel(c, items, refs)}
              aria-describedby="board-kbd-hint"
              onFocus={(e) => e.target === e.currentTarget && !selRef.current.has(c.id) && setSel(new Set([c.id]))}
            >
              {s.straight ? <line {...ends} className="hit" /> : <path d={s.d} className="hit" />}
              {s.straight ? <line {...ends} {...paint} /> : <path d={s.d} {...paint} />}
              {c.text && editing !== c.id && (
                <text x={s.mid.x} y={s.mid.y - 6} textAnchor="middle">
                  {c.text}
                </text>
              )}
            </g>
          );
        })}
        {drag?.mode === "pen" && <polyline className="b-pen-draft" points={drag.points.map((p) => `${p.x},${p.y}`).join(" ")} style={{ stroke: penColor }} />}
        {guides?.lines.map((l) => <line key={`l${l.x1}:${l.y1}:${l.x2}`} className="b-guide" {...l} />)}
        {guides?.gaps.map((l) => <GapHint key={`g${l.x1}:${l.y1}:${l.x2}`} {...l} tick={5 / vp.zoom} />)}
        {proposal && <SmartGhost proposal={proposal} arrows={replaced!} />}
        {draft && <path className="b-link-draft" d={draft.d} />}
        {targetBox && <rect className="b-link-target" x={targetBox.x - 4} y={targetBox.y - 4} width={targetBox.w + 8} height={targetBox.h + 8} rx={8} />}
        {selected.length === 1 && selected[0]!.kind === "connector" && !isPinned(selected[0]!) && editing !== selected[0]!.id &&
          (["from", "to"] as const).map((end) => {
            const at = arrowShape(shown(selected[0]!), byId)?.[end];
            return at && <circle key={end} className="b-link-end" data-end={end} data-end-of={selected[0]!.id} cx={at.x} cy={at.y} r={6 / vp.zoom} strokeWidth={2 / vp.zoom} />;
          })}
      </svg>
      {links
        .filter((c) => editing === c.id)
        .map((c) => {
          const at = arrowShape(c, byId)?.mid ?? { x: c.x, y: c.y };
          return (
            <div key={c.id} className="b-link-edit" style={{ left: at.x - 80, top: at.y - 18 }}>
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
            className={cx("b-item", `b-${i.kind}`, i.kind === "sticky" && "tf-paper", i.kind === "shape" && `shape-${i.style.shape ?? "rect"}`, textRoom(i) && "shape-own", `size-${sizeOf(i)}`, i.kind === "text" && i.style.textSize && "sized", sel.has(i.id) && "sel", r?.missing && "missing", coming(i.id) && "b-come")}
            style={{ left: i.x, top: i.y, width: i.w, height: i.h, zIndex: 2, ["--fill" as string]: fill(i.color, i.kind === "shape" ? "white" : i.kind === "table" ? "gray" : "yellow"), ...textStyle(i), ...roomStyle(i) }}
          >
            {i.kind === "shape" && <ShapeArt item={i} editing={editing === i.id} />}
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
              <FittedText item={i} selected={sel.has(i.id)} onTick={onTick} />
            )}
            {isPinned(i) && <Pin size={12} className="b-pin" aria-label="Pinned" />}
            <VoteBadge item={i} />
            {!inShareView && <MadeLink item={i} refs={refs} selected={sel.has(i.id)} />}
          </div>
        );
      })}
      {comments.map((c) => (
        <CommentPin key={c.id} comment={c} at={commentAnchor(c, items)} open={openComment === c.id} onOpen={() => setOpenComment(openComment === c.id ? null : c.id)} />
      ))}
      {selected.length === 1 && isBox(selected[0]!) && !isPinned(selected[0]!) && editing !== selected[0]!.id && !voting && <ResizeHandles item={selected[0]!} zoom={vp.zoom} />}
      <GroupOutlines items={items} sel={sel} zoom={vp.zoom} />
      {board.steps ? <StepsLayer board={board} /> : <QuickDots board={board} />}
      {presenting === null && <DrawGhost boardId={board.boardId} items={items} />}
      {drag?.mode === "room" && drag.axis && <RoomLine drag={drag} view={visibleBox(liveView.current, screen.w, screen.h)} zoom={vp.zoom} />}
      {drag?.mode === "marquee" && (
        <div className="b-marquee" style={{ left: Math.min(drag.start.x, drag.now.x), top: Math.min(drag.start.y, drag.now.y), width: Math.abs(drag.now.x - drag.start.x), height: Math.abs(drag.now.y - drag.start.y) }} />
      )}
    </div>
  );
}

/** Where the make-room line was put, and how much room it has made so far. */
function RoomLine({ drag, view, zoom }: { drag: Extract<Drag, { mode: "room" }>; view: Box; zoom: number }) {
  const at = drag.start[drag.axis!];
  const style = drag.axis === "x" ? { left: at, top: view.y, width: drag.by, height: view.h } : { left: view.x, top: at, width: view.w, height: drag.by };
  return <div className={cx("b-room", drag.axis)} style={{ ...style, ["--px" as string]: `${1 / zoom}px` }} aria-hidden />;
}
