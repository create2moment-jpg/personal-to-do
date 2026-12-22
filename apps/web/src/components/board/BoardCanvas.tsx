import type { QueryClient } from "@tanstack/react-query";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, ArrowLeft, BringToFront, Circle, Columns3, Copy, Diamond, Download, ImagePlus, LayoutGrid, Link2, ListTodo, Lock, LockOpen, Map as MapIcon, Maximize, MessageSquare, Minus, MoreHorizontal, Network, Pin, PinOff, Plus, Presentation, Redo2, RotateCcw, Search, SendToBack, Square, StickyNote, Trash2, Undo2, Vote } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { align, type BoardItem, type BoardMeta, bounds, cardsIn, center, commentAnchor, commentsOf, distribute, edgePoint, fill, findItems, isBox, isKanbanColumn, isPinned, itemText, openComments, PALETTE, PIN, slideArea, tidy } from "../../lib/board";
import { loadGone } from "../../lib/boardGone";
import { focusable, itemLabel, stopLabel } from "../../lib/boardKeys";
import { CHUNK, patchOf, saveOutbox } from "../../lib/boardSync";
import { ensureUnlocked, requestUnlock } from "../../lib/lock";
import { cx } from "../../lib/util";
import { CommentPin, CommentPopover, CommentsPanel, VoteBadge, VoteBanner } from "../boardComments";
import { FindBar, Minimap, PresentBar } from "../boardExtras";
import { FittedText, GrowToFit } from "../boardFit";
import { TableBody } from "../boardTable";
import { restoreBoard } from "../boardTrash";
import { BoardImage } from "./BoardImage";
import { CardPicker } from "./CardPicker";
import { Editor } from "./Editor";
import { EXPORTS, TOOLS } from "./tools";
import { useBoardConflicts } from "./useBoardConflicts";
import { useBoardEditing } from "./useBoardEditing";
import { useBoardGestures } from "./useBoardGestures";
import { useBoardKeyboard } from "./useBoardKeyboard";
import { useBoardSaving } from "./useBoardSaving";
import { useBoardState } from "./useBoardState";
import { useBoardView } from "./useBoardView";

/** Delete a board now (it waits in "Recently deleted" until you delete it for good); the toast's Undo brings it back. */
async function deleteBoardWithUndo(qc: QueryClient, id: string, title: string): Promise<boolean> {
  try {
    await api.deleteBoard(id);
  } catch (e) {
    toast.error(`Could not delete the board: ${(e as Error).message}`);
    return false;
  }
  qc.setQueryData<BoardMeta[]>(["boards"], (old) => old?.filter((b) => b.id !== id));
  qc.removeQueries({ queryKey: ["board", id] }); // note previews must not keep showing it
  for (const k of ["boards", "board-trash"]) void qc.invalidateQueries({ queryKey: [k] });
  toast(`Deleted “${title}”`, {
    id: `board-delete-${id}`,
    description: "It is in Recently deleted on the Boards screen.",
    duration: 8000,
    action: {
      label: "Undo",
      onClick: () => void restoreBoard(qc, id).catch((e: Error) => toast.error(`Could not restore the board: ${e.message}`)),
    },
  });
  return true;
}

/** One board's canvas. The parts live next to this file: state, view, saving, conflicts, editing, gestures, keyboard and drawing. */
export function BoardCanvas({ boardId }: { boardId: string }) {
  const state = useBoardState(boardId);
  const withView = { ...state, ...useBoardView(state) };
  const withSaving = { ...withView, ...useBoardSaving(withView) };
  const withConflicts = { ...withSaving, ...useBoardConflicts(withSaving) };
  const withEditing = { ...withConflicts, ...useBoardEditing(withConflicts) };
  const withGestures = { ...withEditing, ...useBoardGestures(withEditing) };
  useBoardKeyboard(withGestures);
  const board = withGestures;
  const {
    ui, qc, meta, setMeta, items, refs, tool, setTool, sel, selRef, setSel, editing, setEditing, cell, cellDraft, editDraft, commentDraft,
    flushDraftsRef, drag, gridSnap, setGridSnap, cardPicker, setCardPicker, penColor, setPenColor, imageInput, saveState, live, stage, itemsRef,
    openComment, setOpenComment, commentsPanel, setCommentsPanel, showResolved, setShowResolved, voting, resultsOpen, setResultsOpen, vp, finder,
    setFinder, hit, setHit, showMap, presenting, exportOpen, setExportOpen, moreOpen, setMoreOpen, screen, matches, slideList, centerOn, showMatch,
    toggleMap, startPresent, stopPresent, stepSlide, toWorld, zoomAt, fit, lockedOut, boardGone, goneForGood, loadError, setLoadError, pendingBox,
    lockedRef, goneCopy, load, sync, settle, leaveToBoards, bringBack, update, reofferSoon, removeSelection, commitText, addComment, saveCommentText,
    closeComment, resolveComment, deleteComment, goToComment, clearVotes, toggleVoting, arrange, mindLayout, insertKanban, addColumn, undo, redo, topZ,
    add, endCell, tableOp, toggleHeader, duplicate, toTask, placeImage, onPointerDown, onPointerMove, onPointerUp, onWheel, onDoubleClick,
  } = board;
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

  if (boardGone)
    return (
      <div className="locked-panel" role="alert" aria-label="Board deleted">
        <Trash2 size={28} />
        <h2>This board was deleted</h2>
        <p className="faint">
          {goneForGood
            ? "It was deleted for good in another tab or on another device. Your changes here are kept; “Restore as a new board” saves them in a new board."
            : meta?.locked
              ? "It was deleted in another tab or on another device. Your changes here are kept in this page only, not in the browser, because the board is locked. Bring the board back to save them."
              : "It was deleted in another tab or on another device. Your changes here are kept; bring the board back to save them."}
        </p>
        <div style={{ display: "flex", gap: 8 }}>
          <button
            className="btn ghost"
            onClick={() => {
              if (!lockedRef.current) saveOutbox(boardId, null);
              leaveToBoards();
            }}
          >
            <ArrowLeft /> All boards
          </button>
          {!goneForGood && (
            <button className="btn primary" onClick={() => void bringBack()}>
              <RotateCcw /> Restore this board
            </button>
          )}
          {(itemsRef.current.length > 0 || goneCopy.current.length > 0 || !!pendingBox.current?.up.length) && (
            <button
              className="btn"
              onClick={async () => {
                try {
                  flushDraftsRef.current(); // a text box that was open when the board went
                  if (lockedRef.current && !(await ensureUnlocked())) return;
                  const nb = await api.createBoard({ title: `${meta?.title ?? "Board"} (restored)` });
                  if (lockedRef.current) await api.lockBoard(nb.id); // the copy of a locked board is locked before any text goes in
                  const whole = [...(itemsRef.current.length ? itemsRef.current : goneCopy.current.length ? goneCopy.current : (pendingBox.current?.up ?? []).map((u) => u.item))].sort((a, b) => (a.kind === "connector" ? 1 : 0) - (b.kind === "connector" ? 1 : 0)).map((i) => patchOf({ ...i, updated_at: undefined }, undefined));
                  for (let n = 0; n < whole.length; n += CHUNK) await api.boardChanges(nb.id, whole.slice(n, n + CHUNK), []);
                  saveOutbox(boardId, null);
                  if (lockedRef.current) {
                    // the new board has it all: nothing of the old one waits in this page any more
                    pendingBox.current = null;
                    sync.up = new Set();
                    sync.del = new Set();
                  }
                  void qc.invalidateQueries({ queryKey: ["boards"] });
                  ui.navigate("boards", nb.id);
                } catch (e) {
                  toast.error("Could not restore the board", { description: (e as Error).message });
                }
              }}
            >
              Restore as a new board
            </button>
          )}
        </div>
      </div>
    );
  if (lockedOut)
    return (
      <div className="locked-panel" role="region" aria-label="Locked board">
        <Lock size={28} />
        <h2>Locked board</h2>
        <p className="faint">This board is locked. Its text is encrypted on this computer.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn ghost" onClick={() => leaveToBoards()}>
            <ArrowLeft /> All boards
          </button>
          <button
            className="btn primary"
            onClick={async () => {
              if (await requestUnlock()) await load();
            }}
          >
            <LockOpen /> Unlock
          </button>
        </div>
      </div>
    );
  if (!meta && loadError)
    return (
      <div className="locked-panel" role="alert" aria-label="Board not loaded">
        <h2>This board could not be loaded</h2>
        <p className="faint">{loadError} Your boards are safe on this computer; this screen only could not reach them.</p>
        <div style={{ display: "flex", gap: 8 }}>
          <button className="btn ghost" onClick={() => leaveToBoards()}>
            <ArrowLeft /> All boards
          </button>
          <button className="btn primary" onClick={() => void load().catch((e: Error) => setLoadError(e.message))}>
            Try again
          </button>
        </div>
      </div>
    );
  if (!meta) return <div className="page faint">Loading board…</div>;
  const byId = new Map(items.map((i) => [i.id, i]));
  const frames = items.filter((i) => i.kind === "frame").sort((a, b) => a.z - b.z);
  const boxes = items.filter((i) => i.kind !== "frame" && isBox(i)).sort((a, b) => a.z - b.z);
  const links = items.filter((i) => i.kind === "connector");
  const selected = items.filter((i) => sel.has(i.id));
  const selBox = bounds(selected);
  const one = selected.length === 1 ? selected[0]! : null;
  const grid = 20 * vp.zoom;
  const comments = commentsOf(items);
  const openCount = openComments(items).length;
  const openItem = openComment ? comments.find((c) => c.id === openComment) : undefined;
  const openAt = openItem ? commentAnchor(openItem, items) : null;
  const openTarget = openItem?.to_id ? byId.get(openItem.to_id) : undefined;

  const copyLink = async () => {
    await navigator.clipboard.writeText(`[[board:${meta.title}]]`).catch(() => undefined);
    toast.success("Link copied", { description: `Paste [[board:${meta.title}]] into any note.` });
  };
  const toggleLock = async () => {
    await settle();
    if (!meta.locked && loadGone(boardId).length) {
      // their text is stored readable in this browser: decide about it first, then nothing readable stays behind
      toast.error("Restore or discard the kept text first", { description: "Then lock the board." });
      toast.dismiss(`board-gone-${boardId}`); // it may be up already: offered again, next to the reason
      reofferSoon();
      return;
    }
    if (!(await ensureUnlocked())) return;
    try {
      const b = meta.locked ? await api.removeBoardLock(boardId) : await api.lockBoard(boardId);
      lockedRef.current = !!b.locked;
      setMeta(b);
      void qc.invalidateQueries({ queryKey: ["boards"] });
      if (b.locked) await load({ keepView: true }); // saves onto the board what closed tabs left in this browser, then removes it
      toast.success(b.locked ? "Board locked" : "Lock removed");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const runExport = (fn: (typeof EXPORTS)[number][1]) => {
    setExportOpen(false);
    void fn(items, refs, meta.title).catch((e: Error) => toast.error(`Export failed: ${e.message}`));
  };
  const removeBoard = async () => {
    await settle(); // nothing typed in the last moments is lost if the delete is undone
    if (await deleteBoardWithUndo(qc, boardId, meta.title)) ui.navigate("boards");
  };

  return (
    <div className={cx("board-shell", presenting !== null && "presenting")}>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {live}
      </div>
      <a
        href="#board-canvas"
        className="board-skip"
        onClick={(e) => {
          e.preventDefault();
          stage.current?.focus();
        }}
      >
        Skip to the board
      </a>
      <p id="board-kbd-hint" className="sr-only">
        Arrow keys move between items. Page Down and Page Up step through every item, then the arrows, then the comments. Enter or F2 edits the item or an arrow label. Delete removes it. Shift with arrows moves it. N adds a sticky note in the middle of the view. Escape leaves the board.
      </p>
      <div className="board-top">
        <button className="btn icon sm ghost" aria-label="All boards" onClick={() => leaveToBoards()}>
          <ArrowLeft />
        </button>
        <input
          className="board-title"
          aria-label="Board title"
          defaultValue={meta.title}
          onBlur={(e) => e.target.value.trim() && e.target.value !== meta.title && void api.updateBoard(boardId, { title: e.target.value }).then((b) => setMeta(b))}
          onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
        />
        <span className={cx("board-save", saveState)} role="status" aria-live="polite">
          {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes…" : "Not saved"}
        </span>
        <div className="board-actions">
          <button className="btn sm ghost" aria-pressed={finder !== null} title="Find on this board — Ctrl+F" onClick={() => setFinder((f) => (f === null ? "" : null))}>
            <Search /> <span className="lbl">Find</span>
          </button>
          <button className="btn sm ghost" title="Present: each frame becomes a slide (← → to move, Esc to stop)" onClick={startPresent}>
            <Presentation /> <span className="lbl">Present</span>
          </button>
          <span className="board-wide">
            <button className="btn sm ghost" title="Copy a link to paste into a note — the note then shows this board" onClick={copyLink}>
              <Copy /> Link for a note
            </button>
            <button className="btn sm ghost" title={meta.locked ? "Store this board unencrypted again" : "Encrypt this board's text with your lock password; it is left out of search"} onClick={() => void toggleLock()}>
              {meta.locked ? <LockOpen /> : <Lock />} {meta.locked ? "Remove lock" : "Lock"}
            </button>
            <button className="btn sm ghost" onClick={() => imageInput.current?.click()} title="Add an image (or paste / drop one on the board)">
              <ImagePlus /> Image
            </button>
            <button className="btn icon sm ghost" aria-label="Insert kanban" title="Insert kanban: three columns (To do, Doing, Done)" onClick={insertKanban}>
              <Columns3 />
            </button>
            <button className="btn sm ghost" onClick={() => setCardPicker(true)} title="Add a live card for a task or note">
              <Link2 /> Card
            </button>
            <button className="btn sm ghost" aria-pressed={commentsPanel} title="Your review comments on this board" onClick={() => setCommentsPanel((o) => !o)}>
              <MessageSquare /> Comments {openCount}
            </button>
            <button className="btn sm ghost" aria-pressed={voting} title="Dot-voting for workshops: click items to add dots" onClick={toggleVoting}>
              <Vote /> Vote
            </button>
            <span style={{ position: "relative" }}>
              <button className="btn sm ghost" aria-expanded={exportOpen} onClick={() => setExportOpen((o) => !o)} title="Download the board">
                <Download /> Export
              </button>
              {exportOpen && (
                <div className="menu-pop" role="menu" aria-label="Export" onMouseLeave={() => setExportOpen(false)}>
                  {EXPORTS.map(([label, fn]) => (
                    <button key={label} role="menuitem" onClick={() => runExport(fn)}>
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </span>
            <button className="btn icon sm ghost danger" aria-label="Delete board" onClick={removeBoard}>
              <Trash2 />
            </button>
          </span>
          <span className="board-narrow" style={{ position: "relative" }}>
            <button className="btn sm ghost" aria-label="More board actions" aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen((o) => !o)}>
              <MoreHorizontal /> <span className="lbl">More</span>
            </button>
            {moreOpen && (
              <div className="menu-pop board-more" role="menu" aria-label="More board actions" onMouseLeave={() => setMoreOpen(false)}>
                {(
                  [
                    ["Link for a note", copyLink],
                    [meta.locked ? "Remove lock" : "Lock", () => void toggleLock()],
                    ["Image", () => imageInput.current?.click()],
                    ["Insert kanban", insertKanban],
                    ["Card", () => setCardPicker(true)],
                    [`Comments ${openCount}`, () => setCommentsPanel((o) => !o)],
                    ["Vote", toggleVoting],
                    ...EXPORTS.map(([label, fn]) => [`Export ${label}`, () => runExport(fn)] as const),
                    ["Delete board", removeBoard],
                  ] as const
                ).map(([label, fn]) => (
                  <button
                    key={label}
                    role="menuitem"
                    className={label === "Delete board" ? "danger" : undefined}
                    onClick={() => {
                      setMoreOpen(false);
                      fn();
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            )}
          </span>
          <input
            ref={imageInput}
            type="file"
            hidden
            accept="image/png,image/jpeg,image/gif,image/webp"
            aria-label="Add an image to the board"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void placeImage(f);
            }}
          />
        </div>
      </div>

      <div
        ref={stage}
        className={cx("board-stage", `tool-${tool}`, drag?.mode === "pan" && "panning", voting && "voting", commentsPanel && "with-comments")}
        style={{ backgroundSize: `${grid}px ${grid}px`, backgroundPosition: `${vp.x}px ${vp.y}px` }}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onWheel={onWheel}
        onDoubleClick={onDoubleClick}
        onDragOver={(e) => e.dataTransfer.types.includes("Files") && e.preventDefault()}
        onDrop={(e) => {
          const files = [...e.dataTransfer.files].filter((f) => f.type.startsWith("image/"));
          if (!files.length) return;
          e.preventDefault();
          const at = toWorld(e.clientX, e.clientY);
          files.slice(0, 10).forEach((f, n) => void placeImage(f, { x: at.x + n * 30, y: at.y + n * 30 }));
        }}
        aria-label="Board canvas"
        role="application"
        tabIndex={-1}
      >
        <div className="board-world" style={{ transform: `translate(${vp.x}px, ${vp.y}px) scale(${vp.zoom})` }}>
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

        {selBox && !drag && !editing && !voting && (
          <div className="b-toolbar" role="toolbar" aria-label="Selection" style={{ left: Math.max(8, selBox.x * vp.zoom + vp.x), top: Math.max(8, selBox.y * vp.zoom + vp.y - 52) }} onPointerDown={(e) => e.stopPropagation()}>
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
            {one?.kind === "connector" && (
              <button className="btn sm ghost" onClick={() => update(sel, (i) => ({ style: { ...i.style, end: i.style.end === "none" ? "arrow" : "none" } }))}>
                {one.style.end === "none" ? "Add arrowhead" : "Plain line"}
              </button>
            )}
            {one && (one.kind === "sticky" || one.kind === "text") && one.text.trim() && (
              <>
                <span className="b-sep" />
                <button className="btn sm ghost" onClick={() => void toTask(one.id)} title="Create a task from this and keep it here as a live card">
                  <ListTodo /> To task
                </button>
              </>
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
            <button className="btn icon sm ghost" aria-label="Duplicate" onClick={() => duplicate(selected)}>
              <Copy />
            </button>
            <button className="btn icon sm ghost danger" aria-label="Delete selection" onClick={removeSelection}>
              <Trash2 />
            </button>
          </div>
        )}

        {finder !== null && presenting === null && !voting && (
          <FindBar
            query={finder}
            onQuery={(q) => {
              setFinder(q);
              setHit(0);
              const m = findItems(items, refs, q)[0];
              if (m) {
                setSel(new Set([m.id]));
                centerOn(m.x + m.w / 2, m.y + m.h / 2, Math.max(vp.zoom, 0.8));
              } else if (q.trim()) setSel(new Set()); // no match: nothing stays selected
            }}
            count={matches.length}
            index={Math.min(hit, Math.max(0, matches.length - 1))}
            onStep={(d) => matches.length && showMatch((hit + d + matches.length) % matches.length)}
            onClose={() => setFinder(null)}
          />
        )}
        {presenting !== null && (
          <>
            {slideList[presenting] && (
              <div
                className="b-present-spot"
                aria-hidden
                style={(() => {
                  const a = slideArea(slideList[presenting]!);
                  return { left: a.x * vp.zoom + vp.x, top: a.y * vp.zoom + vp.y, width: a.w * vp.zoom, height: a.h * vp.zoom };
                })()}
              />
            )}
            <div
              className="b-present-cover"
              aria-hidden
              onPointerDown={(e) => e.stopPropagation()}
              onWheel={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onClick={(e) => stepSlide(e.shiftKey ? -1 : 1)}
            />
            <PresentBar index={presenting} total={slideList.length} title={slideList[presenting]?.title ?? ""} onStep={stepSlide} onExit={stopPresent} />
          </>
        )}
        {presenting === null && voting && (
          <VoteBanner
            items={items}
            refs={refs}
            onDone={toggleVoting}
            onClear={clearVotes}
            resultsOpen={resultsOpen}
            setResultsOpen={setResultsOpen}
            onGo={(i) => centerOn(i.x + i.w / 2, i.y + i.h / 2, Math.max(vp.zoom, 0.8))}
          />
        )}
        {presenting === null && openItem && openAt && (
          <CommentPopover
            key={openItem.id}
            comment={openItem}
            target={openTarget ? itemText(openTarget, refs).trim().split("\n")[0]!.slice(0, 40) || openTarget.kind : ""}
            left={Math.max(8, Math.min(screen.w - 296, (openAt.x + PIN + 6) * vp.zoom + vp.x))}
            top={Math.max(8, Math.min(screen.h - 200, openAt.y * vp.zoom + vp.y))}
            onDraft={(t) => (commentDraft.current = { id: openItem.id, text: t })}
            onSave={(t) => saveCommentText(openItem.id, t)}
            onClose={(t) => closeComment(openItem.id, t)}
            onResolve={(t, r) => resolveComment(openItem.id, t, r)}
            onDelete={() => deleteComment(openItem.id)}
          />
        )}
        {presenting === null && commentsPanel && (
          <CommentsPanel comments={comments} items={items} refs={refs} showResolved={showResolved} onShowResolved={setShowResolved} onPick={goToComment} onClose={() => setCommentsPanel(false)} />
        )}
        {presenting === null && showMap && items.length > 0 && <Minimap items={items} vp={vp} screen={screen} onCenter={(x, y) => centerOn(x, y)} />}
        <div className="b-tools" role="toolbar" aria-label="Board tools" onPointerDown={(e) => e.stopPropagation()}>
          {TOOLS.map((t) => (
            <button key={t.id} disabled={voting} className={cx("btn icon ghost", tool === t.id && "on")} aria-pressed={tool === t.id} aria-label={`${t.label} (${t.key})`} title={`${t.label} — ${t.key}`} onClick={() => setTool(t.id)}>
              <t.icon />
            </button>
          ))}
          {tool === "pen" &&
            ["#3b3b45", "#d93f3f", "#2f7de1", "#2f9e60", "#db7a1f"].map((c) => (
              <button key={c} className={cx("b-swatch pen", penColor === c && "on")} style={{ background: c }} aria-label={`Pen colour ${c}`} onClick={() => setPenColor(c)} />
            ))}
          <span className="b-sep h" />
          <button className="btn icon ghost" aria-label="Undo" title="Undo — Ctrl+Z" onClick={undo}>
            <Undo2 />
          </button>
          <button className="btn icon ghost" aria-label="Redo" title="Redo — Ctrl+Shift+Z" onClick={redo}>
            <Redo2 />
          </button>
        </div>

        <div className="b-zoom" onPointerDown={(e) => e.stopPropagation()}>
          <label className="b-snap" title="Snap to a 10 px grid">
            <input type="checkbox" checked={gridSnap} onChange={(e) => setGridSnap(e.target.checked)} /> Snap
          </label>
          <button className="btn icon sm ghost" aria-label="Zoom out" onClick={() => zoomAt(1 / 1.2)}>
            <Minus />
          </button>
          <span className="b-zoom-pct">{Math.round(vp.zoom * 100)}%</span>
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
        {items.length === 0 && (
          <div className="b-hint" aria-hidden>
            Double-click anywhere for a sticky note · <b>S</b> sticky · <b>T</b> text · <b>R</b> shape · <b>F</b> frame · <b>L</b> arrow · <b>P</b> pen · <b>B</b> table · paste or drop images · Ctrl+scroll to zoom · Space+drag to pan
          </div>
        )}
      </div>
      {cardPicker && (
        <CardPicker
          onClose={() => setCardPicker(false)}
          onPick={async (refType, refId) => {
            setCardPicker(false);
            const r = stage.current!.getBoundingClientRect();
            add("card", toWorld(r.left + r.width / 2, r.top + r.height / 2), { ref_type: refType, ref_id: refId, color: null });
            setEditing(null);
            await settle();
            await load(); // the card's live title and status
          }}
        />
      )}
    </div>
  );
}
