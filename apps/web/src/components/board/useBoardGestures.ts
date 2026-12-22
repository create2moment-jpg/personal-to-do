import { type BoardItem, inside, isBox, isPinned, kanbanDrop, newId, place, simplifyStroke, snap, strokeToItem } from "../../lib/board";
import { geometryStep } from "../../lib/boardHistory";
import type { WithEditing } from "./useBoardEditing";

/** Pointer, wheel and double-click on the canvas. */
export function useBoardGestures(board: WithEditing) {
  const {
    ui, items, setItems, tool, setTool, sel, setSel, editing, setEditing, setCellBoth, drag, setDrag, gridSnap, penColor, setSaveState, stage, space,
    history, dragStart, itemsRef, votingRef, vp, setVp, toWorld, zoomAt, sync, flush, commit, vote, topZ, add,
  } = board;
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
  return {
    onPointerDown, onPointerMove, onPointerUp, onWheel, onDoubleClick,
  };
}
export type WithGestures = WithEditing & ReturnType<typeof useBoardGestures>;
