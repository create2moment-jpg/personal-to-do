import { askBeforeLosing } from "../../lib/unsaved";
import { explainUnsupported, isSvg } from "../../lib/noteImages";
import { useEffect } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { lastShape, shapeSize } from "../../lib/boardShapes";
import { addKanbanColumn, addMindNode, type BoardItem, bounds, commentAnchor, DEFAULT_SIZE, fitBox, formatTable, isBox, isPinned, isVotable, mindMapLayout, MAX_TEXT, newId, newKanban, parseTable, PIN, place, resizedTable, snap, totalVotes, visibleBox, votesOf } from "../../lib/board";
import { linkedCopy, newArrow, type Side } from "../../lib/boardArrows";
import { copyItems } from "../../lib/boardCopy";
import { fitArrows } from "../../lib/boardFit";
import { group, ungroup } from "../../lib/boardGroups";
import { applyStep } from "../../lib/boardHistory";
import type { Keep } from "../../lib/boardVersions";
import { focusable } from "../../lib/boardKeys";
import type { CellMove } from "../boardTable";
import type { WithConflicts } from "./useBoardConflicts";

/** Changing a board: items, text, tables, comments, votes, mind maps, kanban, undo, duplicates and pictures. */
export function useBoardEditing(board: WithConflicts) {
  const {
    boardId, ui, items, setTool, selRef, setSel, editing, setEditing, cell, cellRef, cellDraft, editDraft, commentDraft, flushDraftsRef, setCellBoth,
    gridSnap, smart, held, announce, say, editingRef, openCommentRef, kbdEdit, stage, history, staleEdit, itemsRef, setOpenComment, setVoting, setResultsOpen, liveView,
    setFinder, screen, setVp, centerOn, toWorld, kbdItem, focusItem, sync, commit, update,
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
    for (const flush of held) any = flush() || any;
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
    centerOn(a.x + PIN / 2, a.y + PIN / 2, Math.max(liveView.current.zoom, 0.8));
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
  const arrange = (pos: { id: string; x: number; y: number }[], keep?: Keep) => pos.length && commit(place(items, pos), { keep });
  /** With smart drawing on, an arrow that is new here is fitted from the start. */
  const fitNew = (next: BoardItem[]) => {
    if (!smart) return next;
    const had = new Set(itemsRef.current.map((i) => i.id));
    return fitArrows(next, new Set(next.filter((i) => i.kind === "connector" && !had.has(i.id)).map((i) => i.id))) ?? next;
  };
  /** Mind map: add a child or sibling of a sticky or shape, lay the tree out again; one undo step. */
  const mindAdd = (id: string, mode: "child" | "sibling") => {
    const r = addMindNode(itemsRef.current, id, mode);
    if (!r) return false;
    commit(fitNew(r.items));
    setSel(new Set([r.id]));
    setEditing(r.id);
    return true;
  };
  /** Quick connect: an empty item next to this one, joined by an arrow, ready to type; one undo step. */
  const addLinked = (id: string, side: Side) => {
    const r = linkedCopy(itemsRef.current, id, side);
    if (!r) return;
    commit(fitNew(r.items));
    setSel(new Set([r.id]));
    kbdEdit.current = r.id;
    setEditing(r.id);
    const it = r.items.find((i) => i.id === r.id)!;
    const seen = visibleBox(liveView.current, screen.w, screen.h);
    if (it.x < seen.x || it.y < seen.y || it.x + it.w > seen.x + seen.w || it.y + it.h > seen.y + seen.h) centerOn(it.x + it.w / 2, it.y + it.h / 2);
    announce("Linked item added. Type to write on it, Escape when done.");
  };
  /** Join the two selected items, from the one that was selected first. */
  const connectSelected = () => {
    const [from, to] = [...selRef.current].filter((id) => itemsRef.current.some((i) => i.id === id && isBox(i)));
    if (!from || !to) return;
    const c = newArrow(from, to, topZ());
    commit(fitNew([...itemsRef.current, c]));
    setSel(new Set([c.id]));
    announce("Items connected with an arrow.");
  };
  const groupSelected = () => {
    const next = group(itemsRef.current, selRef.current);
    if (!next) return;
    commit(next);
    announce("Items grouped. They are selected and moved as one.");
  };
  const ungroupSelected = () => {
    const next = ungroup(itemsRef.current, selRef.current);
    if (!next) return;
    commit(next);
    announce("Group taken apart.");
  };
  const mindLayout = (id: string) => arrange(mindMapLayout(items, id), "tidy");
  const insertKanban = () => {
    const r = stage.current!.getBoundingClientRect();
    const cols = newKanban(toWorld(r.left + r.width / 2, r.top + r.height / 2), itemsRef.current);
    commit([...itemsRef.current, ...cols]);
    setSel(new Set([cols[0]!.id]));
    const bb = bounds(cols)!;
    const vp = liveView.current;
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
    const [w, h] = kind === "shape" ? shapeSize(lastShape()) : DEFAULT_SIZE[kind];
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
      style: kind === "shape" ? { shape: lastShape() } : kind === "table" ? { header: true } : {},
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

  /** Copies next to the originals. */
  const duplicate = (chosen: BoardItem[], sameBoard = true) => {
    const made = copyItems(chosen, itemsRef.current, 30, 30, sameBoard).items;
    commit([...itemsRef.current, ...made]);
    setSel(new Set(made.map((i) => i.id)));
  };

  /** Upload an image and place it (scaled to at most 480 px) centred on a point. */
  /** ``line``: words that come with the picture, put under it in the same step. False: nothing was added. */
  const placeImage = async (file: Blob, at?: { x: number; y: number }, line?: string): Promise<boolean> => {
    if (isSvg(file)) return (explainUnsupported([file]), false);
    const release = askBeforeLosing(() => true); // until the board holds it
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
      const under: BoardItem[] = line ? [{ id: newId(), kind: "text", x: item.x, y: item.y + h + 12, w: Math.max(w, DEFAULT_SIZE.text[0]), h: DEFAULT_SIZE.text[1], z: item.z + 1, text: line.slice(0, MAX_TEXT), color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null }] : [];
      commit([...itemsRef.current, item, ...under]);
      setSel(new Set([item.id]));
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      release();
    }
  };
  return {
    removeSelection, commitText, addComment, saveCommentText, closeComment, resolveComment, deleteComment, goToComment, vote, clearVotes, toggleVoting,
    arrange, addLinked, connectSelected, groupSelected, ungroupSelected, mindAdd, mindLayout, insertKanban, addColumn, undo, redo, topZ, add, startEdit, endCell, tableOp, toggleHeader, duplicate,
    placeImage, fitNew,
  };
}
export type WithEditing = WithConflicts & ReturnType<typeof useBoardEditing>;
