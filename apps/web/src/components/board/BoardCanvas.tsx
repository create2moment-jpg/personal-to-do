import type { QueryClient } from "@tanstack/react-query";
import { AlignCenterHorizontal, AlignCenterVertical, AlignEndHorizontal, AlignEndVertical, AlignHorizontalSpaceAround, AlignStartHorizontal, AlignStartVertical, AlignVerticalSpaceAround, ArrowLeft, BringToFront, Circle, Columns3, Copy, Diamond, Download, ImagePlus, LayoutGrid, Link2, ListTodo, Lock, LockOpen, Map as MapIcon, Maximize, MessageSquare, Minus, MoreHorizontal, Network, Pin, PinOff, Plus, Presentation, Redo2, RotateCcw, Search, SendToBack, Square, StickyNote, Trash2, Undo2, Vote } from "lucide-react";
import { useEffect } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { addKanbanColumn, addMindNode, align, type BoardItem, type BoardMeta, bounds, cardsIn, center, commentAnchor, commentsOf, DEFAULT_SIZE, distribute, edgePoint, fill, findItems, fitBox, formatTable, inside, isBox, isKanbanColumn, isPinned, isVotable, itemText, kanbanDrop, MAX_TEXT, mindMapLayout, newId, newKanban, openComments, PALETTE, parseTable, PIN, place, resizedTable, simplifyStroke, slideArea, snap, strokeToItem, tableFromPaste, tidy, totalVotes, visibleBox, votesOf } from "../../lib/board";
import { loadGone } from "../../lib/boardGone";
import { applyStep, geometryStep } from "../../lib/boardHistory";
import { type Dir, focusable, itemLabel, neighbour, stepStop, stopLabel } from "../../lib/boardKeys";
import { CHUNK, patchOf, saveOutbox } from "../../lib/boardSync";
import { ensureUnlocked, requestUnlock } from "../../lib/lock";
import { invalidateTasks } from "../../lib/queries";
import { cx, isTypingTarget } from "../../lib/util";
import { CommentPin, CommentPopover, CommentsPanel, VoteBadge, VoteBanner } from "../boardComments";
import { FindBar, Minimap, PresentBar } from "../boardExtras";
import { FittedText, GrowToFit } from "../boardFit";
import { type CellMove, TableBody } from "../boardTable";
import { restoreBoard } from "../boardTrash";
import { BoardImage } from "./BoardImage";
import { CardPicker } from "./CardPicker";
import { Editor } from "./Editor";
import { EXPORTS, TOOLS } from "./tools";
import { useBoardConflicts } from "./useBoardConflicts";
import { useBoardSaving } from "./useBoardSaving";
import { boardClip, useBoardState } from "./useBoardState";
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
  const board = withConflicts;
  const {
    ui, qc, meta, setMeta, items, setItems, refs, tool, setTool, sel, selRef, setSel, editing, setEditing, cell, cellRef, cellDraft, editDraft,
    commentDraft, flushDraftsRef, setCellBoth, drag, setDrag, gridSnap, setGridSnap, cardPicker, setCardPicker, penColor, setPenColor, imageInput,
    saveState, setSaveState, live, announce, say, editingRef, openCommentRef, kbdEdit, stage, space, history, staleEdit, dragStart, itemsRef, clipboard,
    setClip, openComment, setOpenComment, commentsPanel, setCommentsPanel, showResolved, setShowResolved, voting, setVoting, resultsOpen, setResultsOpen,
    votingRef, resultsRef, vp, finder, setFinder, hit, setHit, showMap, presenting, setPresenting, exportOpen, setExportOpen, moreOpen, setMoreOpen,
    screen, setVp, presentingRef, matches, slideList, centerOn, showMatch, toggleMap, startPresent, stopPresent, stepSlide, toWorld, zoomAt, fit,
    kbdItem, focusItem, focusStop, lockedOut, boardGone, goneForGood, loadError, setLoadError, pendingBox, lockedRef, goneCopy, load, sync, flush,
    settle, leaveToBoards, bringBack, commit, update, reofferSoon,
  } = board;
  /** Delete what is selected, except pinned items (unpin them first). */
  const removeSelection = () => {
    // exactly what is selected at this moment (the selection and the items are read from refs, never from an older render)
    const chosen = selRef.current;
    const cur = itemsRef.current;
    const keep = cur.filter((i) => chosen.has(i.id) && isPinned(i));
    if (keep.length) toast("Pinned items stay", { description: "Unpin them first to delete them." });
    if (keep.length === chosen.size) return;
    const fromKeyboard = kbdItem();
    const gone = cur.filter((i) => chosen.has(i.id) && !isPinned(i));
    commit(cur.filter((i) => !chosen.has(i.id) || isPinned(i)));
    setSel(new Set(keep.map((i) => i.id)));
    const n = chosen.size - keep.length;
    announce(`${n === 1 ? "Item" : `${n} items`} deleted. Press Control Z to undo.`);
    // keyboard focus moves to the nearest item that is left (the page would otherwise lose it)
    const rest = focusable(itemsRef.current);
    const at = gone.find(isBox) ?? gone[0];
    const ax = at ? at.x + at.w / 2 : 0;
    const ay = at ? at.y + at.h / 2 : 0;
    const near = [...rest].sort((a, b) => Math.hypot(a.x + a.w / 2 - ax, a.y + a.h / 2 - ay) - Math.hypot(b.x + b.w / 2 - ax, b.y + b.h / 2 - ay))[0];
    if (!fromKeyboard) (document.activeElement as HTMLElement | null)?.blur?.();
    else if (near) focusItem(near.id);
    else requestAnimationFrame(() => stage.current?.focus({ preventScroll: true }));
  };
  /** A text box (item, frame title or arrow label) closes with `text`. If a conflict replaced the item while it was open, the
   *  text goes into the copy that was made for it; it never overwrites the other editor's version. */
  const commitText = (id: string, text: string, keepOpen = false) => {
    if (!keepOpen) {
      setEditing(null);
      editDraft.current = null;
    }
    const copyId = staleEdit.current.get(id);
    staleEdit.current.delete(id);
    const cur = itemsRef.current.find((i) => i.id === id);
    if (!cur) return;
    if (copyId && itemsRef.current.some((i) => i.id === copyId)) {
      if (keepOpen) staleEdit.current.set(id, copyId);
      patchItem(copyId, (c) => (c.text === text ? c : { ...c, text }));
      return;
    }
    if (text !== cur.text) update([id], { text });
  };
  /** Comment and vote changes read the latest items, so quick successive actions never act on stale state. */
  const patchItem = (id: string, patch: (i: BoardItem) => BoardItem) => {
    const cur = itemsRef.current;
    const found = cur.find((i) => i.id === id);
    if (!found) return;
    const next = patch(found);
    if (JSON.stringify(next) === JSON.stringify(found)) return;
    commit(cur.map((i) => (i.id === id ? next : i)));
  };
  const addComment = (target: BoardItem) => {
    const c: BoardItem = { id: newId(), kind: "comment", x: target.x + target.w - PIN / 2, y: target.y - PIN / 2, w: PIN, h: PIN, z: topZ(), text: "", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: target.id };
    commit([...itemsRef.current, c]);
    setSel(new Set());
    setOpenComment(c.id);
  };
  const saveCommentText = (id: string, text: string) => patchItem(id, (c) => ({ ...c, text }));
  /** Leaving the page (reload, close, Back, another screen, tab hidden): what is typed in an open text box, table cell or comment
   *  goes into the board's sync now, so the outbox and the page-close request carry it. The boxes stay open. */
  flushDraftsRef.current = () => {
    let any = false;
    const d = editDraft.current;
    if (d && editingRef.current === d.id) {
      const cur = itemsRef.current.find((i) => i.id === d.id);
      if (cur && (d.text !== cur.text || staleEdit.current.has(d.id))) {
        commitText(d.id, d.text, true);
        any = true;
      }
    }
    const cm = commentDraft.current;
    if (cm && openCommentRef.current === cm.id) {
      const cur = itemsRef.current.find((i) => i.id === cm.id);
      if (cur && cm.text !== cur.text && cm.text.trim()) {
        saveCommentText(cm.id, cm.text);
        any = true;
      }
    }
    const c = cellRef.current;
    if (c && cellDraft.current !== null) {
      const cur = itemsRef.current.find((i) => i.id === c.id);
      const next = cur && withDraft(cur);
      if (cur && next && next.text !== cur.text) {
        patchItem(c.id, () => next);
        any = true;
      }
    }
    return any;
  };
  const closeComment = (id: string, text: string) => {
    commentDraft.current = null;
    setOpenComment(null);
    if (!text.trim()) commit(itemsRef.current.filter((i) => i.id !== id)); // an empty comment is not kept
    else saveCommentText(id, text);
  };
  const resolveComment = (id: string, text: string, resolved: boolean) => {
    commentDraft.current = null;
    patchItem(id, (c) => ({ ...c, text, style: { ...c.style, resolved: resolved || undefined } }));
    setOpenComment(null);
  };
  const deleteComment = (id: string) => {
    setOpenComment(null);
    commit(itemsRef.current.filter((i) => i.id !== id));
  };
  const goToComment = (c: BoardItem) => {
    const a = commentAnchor(c, itemsRef.current);
    centerOn(a.x + PIN / 2, a.y + PIN / 2, Math.max(vp.zoom, 0.8));
    setOpenComment(c.id);
  };
  const vote = (id: string, delta: 1 | -1) =>
    patchItem(id, (i) => {
      if (!isVotable(i)) return i;
      const n = Math.max(0, votesOf(i) + delta);
      const { votes: _old, ...rest } = i.style;
      return { ...i, style: n > 0 ? { ...rest, votes: n } : rest };
    });
  const clearVotes = () => {
    const total = totalVotes(itemsRef.current);
    if (!total || !confirm(`Remove all ${total} dot${total === 1 ? "" : "s"} from this board?`)) return;
    commit(
      itemsRef.current.map((i) => {
        if (!votesOf(i) && i.style.votes === undefined) return i;
        const { votes: _old, ...rest } = i.style;
        return { ...i, style: rest };
      }),
    );
  };
  const toggleVoting = () => {
    setVoting((v) => !v);
    setResultsOpen(false);
    setTool("select");
    setSel(new Set());
    setEditing(null);
    setOpenComment(null);
    setFinder(null);
  };
  const arrange = (pos: { id: string; x: number; y: number }[]) => pos.length && commit(place(items, pos));
  /** Mind map: add a child or sibling of a sticky or shape, lay the tree out again; one undo step. */
  const mindAdd = (id: string, mode: "child" | "sibling") => {
    const r = addMindNode(itemsRef.current, id, mode);
    if (!r) return false;
    commit(r.items);
    setSel(new Set([r.id]));
    setEditing(r.id);
    return true;
  };
  const mindLayout = (id: string) => arrange(mindMapLayout(items, id));
  const insertKanban = () => {
    const r = stage.current!.getBoundingClientRect();
    const cols = newKanban(toWorld(r.left + r.width / 2, r.top + r.height / 2), itemsRef.current);
    commit([...itemsRef.current, ...cols]);
    setSel(new Set([cols[0]!.id]));
    const bb = bounds(cols)!;
    const seen = visibleBox(vp, screen.w, screen.h);
    if (bb.x < seen.x || bb.y < seen.y || bb.x + bb.w > seen.x + seen.w || bb.y + bb.h > seen.y + seen.h) setVp(fitBox(bb, screen.w, screen.h, 60, vp.zoom)); // bring it into view
  };
  const addColumn = (col: BoardItem) => {
    const c = addKanbanColumn(itemsRef.current, col);
    if (!c) return;
    commit([...itemsRef.current, c]);
    setSel(new Set([c.id]));
  };
  /** Undo or redo this editor's last step: only what it changed, and never what another tab changed since. */
  const travel = (dir: "undo" | "redo") => {
    const from = dir === "undo" ? history.current.undo : history.current.redo;
    const step = from.pop();
    if (!step) return;
    const r = applyStep(itemsRef.current, step, dir);
    if (!r.changed) {
      // undoing a delete that was refused (the item is back, as the other tab left it): there is nothing to bring back
      const ids = dir === "undo" ? Object.keys(step.after).filter((id) => step.after[id] === null) : [];
      if (ids.length && ids.every((id) => itemsRef.current.some((i) => i.id === id))) {
        say("That delete did not happen", { description: "The item is still on the board: another tab or device had changed it, so it was kept." });
        return;
      }
      say(`Nothing to ${dir}`, { description: "Those items were changed or removed on another tab or device since." });
      return;
    }
    (dir === "undo" ? history.current.redo : history.current.undo).push(step);
    sync.guard(r.guards); // this screen may be older than the server: the server skips what another tab changed since
    commit(r.items, { record: false });
    if (r.skipped) say(`Part of that step was not ${dir === "undo" ? "undone" : "redone"}`, { description: "Another tab or device changed it since, and its change was kept." });
  };
  const undo = () => travel("undo");
  const redo = () => travel("redo");

  const topZ = () => Math.max(0, ...items.map((i) => i.z)) + 1;
  const add = (kind: Exclude<BoardItem["kind"], "connector" | "drawing" | "image" | "comment">, at: { x: number; y: number }, extra: Partial<BoardItem> = {}) => {
    const [w, h] = DEFAULT_SIZE[kind];
    const item: BoardItem = {
      id: newId(),
      kind,
      x: snap(at.x - w / 2, gridSnap),
      y: snap(at.y - h / 2, gridSnap),
      w,
      h,
      z: kind === "frame" ? Math.min(0, ...items.map((i) => i.z)) - 1 : topZ(),
      text: kind === "frame" ? "Frame" : kind === "table" ? "\t\t\n\t\t\n\t\t" : "",
      color: kind === "sticky" ? "yellow" : kind === "shape" ? "white" : kind === "frame" || kind === "table" ? "gray" : null,
      style: kind === "shape" ? { shape: "rect" } : kind === "table" ? { header: true } : {},
      ref_type: null,
      ref_id: null,
      from_id: null,
      to_id: null,
      ...extra,
    };
    commit([...items, item]);
    setSel(new Set([item.id]));
    if (kind === "sticky" || kind === "text" || kind === "shape") setEditing(item.id);
    if (kind === "table") setCellBoth({ id: item.id, r: 0, c: 0 });
    return item;
  };
  const startEdit = (id: string) => {
    const it = itemsRef.current.find((i) => i.id === id);
    if (!it) return;
    kbdEdit.current = id;
    if (it.kind === "card") {
      if (it.ref_type === "task" && it.ref_id) ui.openTask(it.ref_id);
      else if (it.ref_id) ui.navigate("notes", it.ref_id);
    } else if (it.kind === "table") setCellBoth({ id, r: 0, c: 0 });
    else if (it.kind !== "image" && it.kind !== "drawing") setEditing(id);
  };
  // after a keyboard edit, focus returns to the item
  useEffect(() => {
    if (editing || cell || !kbdEdit.current) return;
    const id = kbdEdit.current;
    kbdEdit.current = null;
    requestAnimationFrame(() => stage.current?.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`)?.focus({ preventScroll: true }));
  }, [editing, cell]);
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

  /** A cell edit ends: store the text (one undo step), then move on (Tab on the last cell adds a row) or finish. */
  const endCell = (id: string, r: number, c: number, text: string, move: CellMove) => {
    const cur = cellRef.current;
    if (!cur || cur.id !== id || cur.r !== r || cur.c !== c) return; // a stale blur
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return setCellBoth(null);
    const rows = parseTable(item.text);
    if (rows[r]?.[c] === undefined) return setCellBoth(null);
    const typed = text.replace(/[\t\r\n]+/g, " ");
    const copyId = staleEdit.current.get(id);
    if (copyId && rows[r]![c] !== typed) {
      // a conflict replaced this table while the cell was open: the typed text goes into the copy, theirs stays
      staleEdit.current.delete(id);
      const copy = itemsRef.current.find((i) => i.id === copyId);
      if (copy) {
        const crows = parseTable(copy.text);
        if (crows[r]?.[c] !== undefined) {
          crows[r]![c] = typed;
          patchItem(copyId, (x) => ({ ...x, text: formatTable(crows) }));
        }
      }
      return setCellBoth(null);
    }
    staleEdit.current.delete(id);
    rows[r]![c] = typed;
    let next: { r: number; c: number } | null = null;
    let grow = false;
    if (move) {
      const cols = rows[0]!.length;
      let nr = r;
      let nc = c;
      if (move === "next") [nr, nc] = c + 1 < cols ? [r, c + 1] : [r + 1, 0];
      else if (move === "prev") [nr, nc] = c > 0 ? [r, c - 1] : r > 0 ? [r - 1, cols - 1] : [0, 0];
      else nr = r + 1;
      if (nr >= rows.length && move === "next") grow = rows.length < 50;
      if (nr < rows.length || grow) next = { r: nr, c: nc };
    }
    let updated: BoardItem = { ...item, text: formatTable(rows) };
    if (grow) updated = resizedTable(updated, 1, 0);
    setCellBoth(next ? { id, ...next } : null);
    patchItem(id, () => updated);
  };
  /** The table with what is being typed in its open cell folded in (toolbar actions must not lose it). */
  const withDraft = (item: BoardItem): BoardItem => {
    const cur = cellRef.current?.id === item.id ? cellRef.current : null;
    if (!cur || cellDraft.current === null) return item;
    const rows = parseTable(item.text);
    if (rows[cur.r]?.[cur.c] === undefined) return item;
    rows[cur.r]![cur.c] = cellDraft.current.replace(/[\t\r\n]+/g, " ");
    return { ...item, text: formatTable(rows) };
  };
  /** Toolbar: add or remove a row or column (of the cell being edited, else the last one); keeps what was typed. */
  const tableOp = (id: string, dRows: number, dCols: number) => {
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return;
    const cur = cellRef.current?.id === id ? cellRef.current : null;
    const updated = resizedTable(withDraft(item), dRows, dCols, cur ? { r: cur.r, c: cur.c } : {});
    setCellBoth(null);
    patchItem(id, () => updated);
  };
  const toggleHeader = (id: string) => {
    const item = itemsRef.current.find((i) => i.id === id);
    if (!item) return;
    const updated = withDraft(item);
    setCellBoth(null);
    patchItem(id, () => ({ ...updated, style: { ...updated.style, header: updated.style.header === false } }));
  };

  // ---- pointer handling
  const onPointerDown = (e: React.PointerEvent) => {
    if (editing) return;
    if (votingRef.current) {
      // vote mode: a click adds a dot (Alt+click removes one); nothing else on the canvas reacts
      e.preventDefault();
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-item]")?.dataset.item;
      if (id) vote(id, e.altKey ? -1 : 1);
      return;
    }
    // Keep focus where it is: otherwise the browser's default focus change right
    // after this handler would blur a text box we have just opened.
    e.preventDefault();
    (document.activeElement as HTMLElement | null)?.blur?.();
    const target = e.target as HTMLElement;
    const itemEl = target.closest<HTMLElement>("[data-item]");
    const handle = target.closest<HTMLElement>("[data-resize]");
    const w = toWorld(e.clientX, e.clientY);
    stage.current?.setPointerCapture(e.pointerId);
    if (e.button === 1 || tool === "hand" || space.current) {
      setDrag({ mode: "pan", start: { x: e.clientX, y: e.clientY }, vp: { x: vp.x, y: vp.y } });
      return;
    }
    if (tool === "pen") {
      setDrag({ mode: "pen", points: [w] });
      return;
    }
    if (handle) {
      const it = items.find((i) => i.id === handle.dataset.resize)!;
      setDrag({ mode: "resize", id: it.id, start: w, box: { w: it.w, h: it.h } });
      return;
    }
    if (itemEl) {
      const id = itemEl.dataset.item!;
      if (tool === "connector") {
        setDrag({ mode: "link", from: id, now: w });
        return;
      }
      let next = sel;
      if (e.shiftKey) {
        next = new Set(sel);
        if (next.has(id)) next.delete(id);
        else next.add(id);
      } else if (!sel.has(id)) next = new Set([id]);
      setSel(next);
      // moving a frame carries what is inside it
      const moving = new Set(next);
      for (const id2 of next) {
        const f = items.find((i) => i.id === id2);
        if (f?.kind === "frame") for (const i of items) if (i.kind !== "frame" && isBox(i) && inside(f, i)) moving.add(i.id);
      }
      // pinned items stay where they are
      const origin = new Map(items.filter((i) => moving.has(i.id) && isBox(i) && !isPinned(i)).map((i) => [i.id, { x: i.x, y: i.y }]));
      setDrag({ mode: "move", start: w, origin, moved: false });
      return;
    }
    // empty canvas
    if (tool === "sticky" || tool === "text" || tool === "shape" || tool === "frame" || tool === "table") {
      add(tool, w);
      if (!e.shiftKey) setTool("select");
      return;
    }
    setSel(e.shiftKey ? sel : new Set());
    setDrag({ mode: "marquee", start: w, now: w, additive: e.shiftKey });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (!drag) return;
    const w = toWorld(e.clientX, e.clientY);
    if (drag.mode === "pan") setVp({ ...vp, x: drag.vp.x + e.clientX - drag.start.x, y: drag.vp.y + e.clientY - drag.start.y });
    else if (drag.mode === "marquee" || drag.mode === "link") setDrag({ ...drag, now: w });
    else if (drag.mode === "pen") {
      const last = drag.points[drag.points.length - 1]!;
      if (Math.hypot(w.x - last.x, w.y - last.y) * vp.zoom >= 2) setDrag({ mode: "pen", points: [...drag.points, w] });
    }
    else if (drag.mode === "move") {
      const dx = w.x - drag.start.x;
      const dy = w.y - drag.start.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2 / vp.zoom) return;
      if (!drag.moved) {
        dragStart.current = itemsRef.current;
        setDrag({ ...drag, moved: true });
      }
      setItems((cur) => cur.map((i) => (drag.origin.has(i.id) ? { ...i, x: snap(drag.origin.get(i.id)!.x + dx, gridSnap), y: snap(drag.origin.get(i.id)!.y + dy, gridSnap) } : i)));
    } else if (drag.mode === "resize") {
      setItems((cur) => cur.map((i) => (i.id === drag.id ? { ...i, w: Math.max(40, snap(drag.box.w + w.x - drag.start.x, gridSnap)), h: Math.max(30, snap(drag.box.h + w.y - drag.start.y, gridSnap)) } : i)));
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = drag;
    setDrag(null);
    if (!d) return;
    if (d.mode === "move" && d.moved) {
      for (const id of d.origin.keys()) sync.up.add(id);
      setSaveState("dirty");
      // a card dropped in a kanban column snaps into its stack (part of the same undo step as the move)
      const snapped = kanbanDrop(itemsRef.current, d.origin);
      if (snapped.length) commit(place(itemsRef.current, snapped), { record: false });
      history.current.record(geometryStep(dragStart.current ?? itemsRef.current, itemsRef.current, new Set([...d.origin.keys(), ...snapped.map((p) => p.id)])));
      dragStart.current = null;
      flush();
    } else if (d.mode === "resize") {
      history.current.record(geometryStep(itemsRef.current.map((i) => (i.id === d.id ? { ...i, w: d.box.w, h: d.box.h } : i)), itemsRef.current, new Set([d.id])));
      sync.up.add(d.id);
      setSaveState("dirty");
      flush();
    } else if (d.mode === "marquee") {
      const x = Math.min(d.start.x, d.now.x);
      const y = Math.min(d.start.y, d.now.y);
      const box = { x, y, w: Math.abs(d.now.x - d.start.x), h: Math.abs(d.now.y - d.start.y) };
      if (box.w > 4 || box.h > 4) {
        const hit = items.filter((i) => isBox(i) && i.x >= box.x && i.y >= box.y && i.x + i.w <= box.x + box.w && i.y + i.h <= box.y + box.h).map((i) => i.id);
        setSel(new Set([...(d.additive ? sel : []), ...hit]));
      }
    } else if (d.mode === "pen") {
      if (d.points.length < 2) return;
      const s = strokeToItem(simplifyStroke(d.points, 400, 0.8 / vp.zoom));
      const item: BoardItem = { id: newId(), kind: "drawing", ...s, z: topZ(), color: penColor, style: { vw: s.w, vh: s.h, stroke: 3 }, ref_type: null, ref_id: null, from_id: null, to_id: null };
      commit([...items, item]);
    } else if (d.mode === "link") {
      const el = document.elementFromPoint(e.clientX, e.clientY)?.closest<HTMLElement>("[data-item]");
      const to = el?.dataset.item;
      if (to && to !== d.from && items.find((i) => i.id === to)?.kind !== "connector") {
        const c: BoardItem = { id: newId(), kind: "connector", x: 0, y: 0, w: 0, h: 0, z: topZ(), text: "", color: null, style: { end: "arrow" }, ref_type: null, ref_id: null, from_id: d.from, to_id: to };
        commit([...items, c]);
        setSel(new Set([c.id]));
      }
    }
  };
  const onWheel = (e: React.WheelEvent) => {
    if (e.ctrlKey || e.metaKey) zoomAt(e.deltaY < 0 ? 1.1 : 1 / 1.1, e.clientX, e.clientY);
    else setVp({ ...vp, x: vp.x - e.deltaX, y: vp.y - e.deltaY });
  };
  const onDoubleClick = (e: React.MouseEvent) => {
    if (votingRef.current) return;
    // the stage captures the pointer while pressed, so the event can target the stage itself: look at what is under the pointer
    const under = (e.target === e.currentTarget ? document.elementFromPoint(e.clientX, e.clientY) : e.target) as HTMLElement | null;
    const el = under?.closest<HTMLElement>("[data-item]") ?? null;
    if (!el) {
      add("sticky", toWorld(e.clientX, e.clientY));
      return;
    }
    const it = items.find((i) => i.id === el.dataset.item);
    if (!it) return;
    if (it.kind === "card") {
      if (it.ref_type === "task" && it.ref_id) ui.openTask(it.ref_id);
      else if (it.ref_id) ui.navigate("notes", it.ref_id);
    } else if (it.kind === "table") {
      const td = under?.closest<HTMLElement>("[data-c]");
      setCellBoth({ id: it.id, r: Number(td?.dataset.r ?? 0), c: Number(td?.dataset.c ?? 0) });
    } else setEditing(it.id);
  };

  // ---- keyboard
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // what is selected and on the board right now, not as of the last paint (a key pressed right after a click)
      const sel = selRef.current;
      const items = itemsRef.current;
      if (presentingRef.current !== null) {
        if (e.type !== "keydown") return;
        if (["ArrowRight", "ArrowDown", "PageDown", " ", "Enter"].includes(e.key)) stepSlide(1);
        else if (["ArrowLeft", "ArrowUp", "PageUp", "Backspace"].includes(e.key)) stepSlide(-1);
        else if (e.key === "Home") setPresenting(0);
        else if (e.key === "End") setPresenting(slideList.length - 1);
        else if (e.key === "Escape") stopPresent();
        else return;
        e.preventDefault();
        return;
      }
      if (votingRef.current) {
        // vote mode: Escape leaves it (the results list closes first); undo and redo still work
        if (e.type !== "keydown" || isTypingTarget(e.target)) return;
        const mk = e.key.toLowerCase();
        if (e.key === "Escape") {
          if (resultsRef.current) setResultsOpen(false);
          else toggleVoting();
        } else if ((e.metaKey || e.ctrlKey) && mk === "z") {
          if (e.shiftKey) redo();
          else undo();
        } else if ((e.metaKey || e.ctrlKey) && mk === "y") redo();
        else return;
        e.preventDefault();
        return;
      }
      if (e.type === "keydown" && (e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "f" && !editing) {
        e.preventDefault();
        setFinder((f) => f ?? "");
        return;
      }
      if (editing || isTypingTarget(e.target)) return;
      const mod = e.metaKey || e.ctrlKey;
      if (e.key === " ") {
        space.current = e.type === "keydown";
        e.preventDefault();
        return;
      }
      if (e.type !== "keydown") return;
      const k = e.key.toLowerCase();
      if (mod && k === "z") {
        e.preventDefault();
        if (e.shiftKey) redo();
        else undo();
      } else if (mod && k === "y") {
        e.preventDefault();
        redo();
      } else if (mod && k === "a") {
        e.preventDefault();
        setSel(new Set(items.filter(isBox).map((i) => i.id)));
      } else if (mod && k === "c" && sel.size) {
        setClip(items.filter((i) => sel.has(i.id)));
        const words = boardClip.map((i) => i.text).filter((t) => t && !/^\d+(\.\d+)?,/.test(t)).join("\n");
        if (words) void navigator.clipboard?.writeText(words).catch(() => undefined); // also paste-able into a note or email
      } else if (mod && (k === "v" || k === "d") && (k === "d" ? sel.size : clipboard.current.length)) {
        e.preventDefault();
        duplicate(k === "d" ? items.filter((i) => sel.has(i.id)) : clipboard.current);
      } else if ((e.key === "Delete" || e.key === "Backspace") && sel.size) {
        e.preventDefault();
        removeSelection();
      } else if (!mod && !e.altKey && (e.key === "Enter" || e.key === "F2") && sel.size === 1 && kbdItem() && items.find((i) => i.id === [...sel][0])?.kind !== "table") {
        // keyboard users: Enter (or F2) edits the focused item, cards open
        e.preventDefault();
        startEdit([...sel][0]!);
      } else if (!mod && !e.shiftKey && !e.altKey && e.key === "Enter" && sel.size === 1 && items.find((i) => i.id === [...sel][0])?.kind === "table") {
        e.preventDefault();
        setCellBoth({ id: [...sel][0]!, r: 0, c: 0 });
      } else if (!mod && !e.shiftKey && !e.altKey && (e.key === "Tab" || e.key === "Enter") && sel.size === 1 && mindAdd([...sel][0]!, e.key === "Tab" ? "child" : "sibling")) {
        e.preventDefault();
      } else if (e.key === "Escape") {
        (document.activeElement as HTMLElement | null)?.blur?.(); // leave the board's items
        setSel(new Set());
        setTool("select");
      } else if ((e.key === "PageDown" || e.key === "PageUp") && !mod && !e.altKey && (kbdItem() || !!(document.activeElement as HTMLElement | null)?.closest?.("[data-pin]"))) {
        // keyboard users: step through every item, then the arrows, then the comments
        e.preventDefault();
        const at = (document.activeElement as HTMLElement | null)?.closest?.("[data-pin]")?.getAttribute("data-pin") ?? (sel.size === 1 ? [...sel][0]! : null);
        const next = stepStop(items, at, e.key === "PageDown" ? 1 : -1);
        if (next) focusStop(next);
      } else if (e.key.startsWith("Arrow") && !mod && !e.shiftKey && !e.altKey && sel.size === 1 && kbdItem()) {
        // keyboard users: arrows move between items; Shift+arrows nudge the focused item
        e.preventDefault();
        const next = neighbour(items, [...sel][0]!, e.key.slice(5).toLowerCase() as Dir);
        if (next) focusItem(next.id);
      } else if (e.key.startsWith("Arrow") && sel.size) {
        e.preventDefault();
        const step = e.shiftKey ? 10 : 1;
        const dx = e.key === "ArrowLeft" ? -step : e.key === "ArrowRight" ? step : 0;
        const dy = e.key === "ArrowUp" ? -step : e.key === "ArrowDown" ? step : 0;
        update(sel, (i) => (isPinned(i) ? {} : { x: i.x + dx, y: i.y + dy }));
      } else if (!mod && (k === "+" || k === "=")) zoomAt(1.2);
      else if (!mod && k === "-") zoomAt(1 / 1.2);
      else if (!mod && e.shiftKey && k === "1") fit();
      else if (!mod && !e.shiftKey && !e.altKey && k === "n") {
        e.preventDefault();
        const it = add("sticky", { x: (screen.w / 2 - vp.x) / vp.zoom, y: (screen.h / 2 - vp.y) / vp.zoom });
        announce("Sticky note added in the middle of the view. Type to write on it, Escape when done.");
        kbdEdit.current = it.id;
      } else if (!mod) {
        const t = TOOLS.find((x) => x.key.toLowerCase() === k || (k === "o" && x.id === "shape"));
        if (t) setTool(t.id);
      }
    };
    window.addEventListener("keydown", onKey);
    window.addEventListener("keyup", onKey);
    return () => {
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("keyup", onKey);
    };
  });

  const duplicate = (src: BoardItem[]) => {
    const map = new Map<string, string>();
    const boxes = src.filter(isBox).map((i) => {
      const id = newId();
      map.set(i.id, id);
      return { ...i, id, x: i.x + 30, y: i.y + 30, z: i.kind === "frame" ? i.z : i.z + 0.5 };
    });
    const links = src.filter((i) => i.kind === "connector" && map.has(i.from_id ?? "") && map.has(i.to_id ?? "")).map((i) => ({ ...i, id: newId(), from_id: map.get(i.from_id!)!, to_id: map.get(i.to_id!)! }));
    commit([...items, ...boxes, ...links]);
    setSel(new Set([...boxes, ...links].map((i) => i.id)));
  };

  const toTask = async (id: string) => {
    await settle(); // a late save must not turn the new card back into a sticky
    try {
      await api.boardItemToTask(boardId, id);
      await load({ keepView: true });
      history.current.clear(); // the task now exists on the server: undo must not leave it behind
      invalidateTasks(qc);
      toast.success("Sticky turned into a task", { description: "It stays on the board as a live card. Delete the task from the task list to undo this." });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  /** Upload an image and place it (scaled to at most 480 px) centred on a point. */
  const placeImage = async (file: Blob, at?: { x: number; y: number }) => {
    try {
      const { name } = await api.boardImage(boardId, file);
      // measured from the file itself: the stored picture is behind the API and needs a header to fetch
      const local = URL.createObjectURL(file);
      const dims = await new Promise<{ w: number; h: number }>((resolve) => {
        const img = new Image();
        img.onload = () => resolve({ w: img.naturalWidth || 320, h: img.naturalHeight || 240 });
        img.onerror = () => resolve({ w: 320, h: 240 });
        img.src = local;
      }).finally(() => URL.revokeObjectURL(local));
      const k = Math.min(1, 480 / Math.max(dims.w, dims.h));
      const r = stage.current!.getBoundingClientRect();
      const c = at ?? toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const w = Math.round(dims.w * k);
      const h = Math.round(dims.h * k);
      const item: BoardItem = { id: newId(), kind: "image", x: c.x - w / 2, y: c.y - h / 2, w, h, z: topZ(), text: name, color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null };
      commit([...itemsRef.current, item]);
      setSel(new Set([item.id]));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  useEffect(() => {
    const onPaste = (e: ClipboardEvent) => {
      if (editing || isTypingTarget(e.target)) return;
      const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith("image/"));
      if (file) {
        e.preventDefault();
        void placeImage(file);
        return;
      }
      const pasted = e.clipboardData?.getData("text/plain") ?? "";
      // A table copied from a spreadsheet or written in Markdown becomes one table.
      const pastedTable = tableFromPaste(pasted);
      if (pastedTable) {
        const grid = pastedTable.rows;
        e.preventDefault();
        if (pastedTable.cutRows || pastedTable.cutCols) toast.warning("Table cut to fit", { description: `A table holds 50 rows and 12 columns: ${pastedTable.cutRows ? `${pastedTable.cutRows} row(s)` : ""}${pastedTable.cutRows && pastedTable.cutCols ? " and " : ""}${pastedTable.cutCols ? `${pastedTable.cutCols} column(s)` : ""} were left out.` });
        const r = stage.current!.getBoundingClientRect();
        const c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
        const w = Math.min(960, Math.max(240, grid[0]!.length * 120));
        const h = Math.max(40, grid.length * 36);
        const t: BoardItem = { id: newId(), kind: "table", x: snap(c.x - w / 2, true), y: snap(c.y - h / 2, true), w, h, z: topZ(), text: formatTable(grid), color: "gray", style: { header: true }, ref_type: null, ref_id: null, from_id: null, to_id: null };
        commit([...itemsRef.current, t]);
        setSel(new Set([t.id]));
        return;
      }
      // Text (e.g. a list copied from Miro, a doc or an email): one sticky per line, in a grid.
      const allLines = pasted
        .split(/\r?\n/)
        .map((l) => l.replace(/^\s*(?:[-*•]|\d+[.)]|\[[ xX]\])\s+/, "").trim())
        .filter(Boolean);
      const lines = allLines.slice(0, 200);
      if (!lines.length) return;
      e.preventDefault();
      const r = stage.current!.getBoundingClientRect();
      const c = toWorld(r.left + r.width / 2, r.top + r.height / 2);
      const cols = Math.min(lines.length, 5);
      const [w, h] = DEFAULT_SIZE.sticky;
      const x0 = snap(c.x - (cols * (w + 20)) / 2, true);
      const y0 = snap(c.y - h / 2, true);
      let z = topZ();
      const made: BoardItem[] = lines.map((text, n) => ({ id: newId(), kind: "sticky", x: x0 + (n % cols) * (w + 20), y: y0 + Math.floor(n / cols) * (h + 20), w, h, z: z++, text: text.slice(0, 10_000), color: "yellow", style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }));
      commit([...itemsRef.current, ...made]);
      setSel(new Set(made.map((i) => i.id)));
      if (allLines.length > lines.length) toast.warning(`${lines.length} of ${allLines.length} lines added`, { description: "A paste makes at most 200 stickies; paste the rest again." });
      else if (made.length > 1) toast.success(`${made.length} stickies added`);
      if (lines.some((l) => l.length > MAX_TEXT)) toast.warning("Long lines shortened", { description: `A sticky holds ${MAX_TEXT.toLocaleString()} characters.` });
    };
    // copying something in another app replaces what was copied on the board
    const onBlur = () => setClip([]);
    window.addEventListener("paste", onPaste);
    window.addEventListener("blur", onBlur);
    return () => {
      window.removeEventListener("paste", onPaste);
      window.removeEventListener("blur", onBlur);
    };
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
