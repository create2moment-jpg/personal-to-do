import { useEffect, useRef } from "react";
import { type BoardItem, inside, isBox, isPinned, kanbanDrop, newId, place, simplifyStroke, snap, strokeToItem } from "../../lib/board";
import { geometryStep } from "../../lib/boardHistory";
import { movePinch, type Pinch, startPinch, wheelZoom, zoomAround } from "../../lib/boardZoom";
import type { WithEditing } from "./useBoardEditing";

/** Is the wheel over something on the canvas that scrolls its own content? */
function scrollsItself(from: Element, canvas: Element): boolean {
  for (let el: Element | null = from; el && el !== canvas; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  return false;
}

/** Pointer, wheel and double-click on the canvas. */
export function useBoardGestures(board: WithEditing) {
  const {
    ui, items, setItems, tool, setTool, sel, setSel, editing, setEditing, setCellBoth, drag, setDrag, gridSnap, penColor, setSaveState, stage, space,
    history, dragStart, itemsRef, votingRef, presentingRef, liveView, toWorld, zoomAt, sync, flush, commit, vote, topZ, add,
  } = board;
  // ---- two fingers on a touch screen: pinch to zoom, move both to pan
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<Pinch | null>(null);
  /** What a tap does here (a dot, a new item): done when the finger is lifted, because a second finger may still make it a pinch. */
  const tap = useRef<(() => void) | null>(null);
  const fingers = () => {
    const r = stage.current!.getBoundingClientRect();
    const [a, b] = [...touches.current.values()].map((p) => ({ x: p.x - r.left, y: p.y - r.top }));
    return [a!, b!] as const;
  };
  /** Forget the drag that is running and put back what it had moved. */
  const cancelDrag = () => {
    if (drag?.mode === "move" && drag.moved) setItems((cur) => cur.map((i) => (drag.origin.has(i.id) ? { ...i, ...drag.origin.get(i.id)! } : i)));
    else if (drag?.mode === "resize") setItems((cur) => cur.map((i) => (i.id === drag.id ? { ...i, ...drag.box } : i)));
    dragStart.current = null;
    setDrag(null);
  };
  /** A second finger went down: from here on it is a pinch. Returns true while one is running. */
  const touchDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch") return false;
    if (e.isPrimary) touches.current.clear(); // the first finger: anything still noted was lifted unseen
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (touches.current.size === 2) {
      cancelDrag();
      tap.current = null;
      liveView.finish();
      pinch.current = startPinch(liveView.current, ...fingers());
    }
    if (!pinch.current) return false;
    e.preventDefault();
    stage.current?.setPointerCapture(e.pointerId);
    return true;
  };
  const touchUp = (e: React.PointerEvent) => {
    touches.current.delete(e.pointerId);
    if (touches.current.size < 2) pinch.current = null; // the finger that is left does nothing until it is lifted too
  };
  // ---- pointer handling
  const onPointerDown = (e: React.PointerEvent) => {
    if (touchDown(e)) return;
    if (editing) return;
    liveView.finish(); // a zoom that is still gliding: what is under the pointer now is what counts
    if (votingRef.current) {
      // vote mode: a click adds a dot (Alt+click removes one); nothing else on the canvas reacts
      e.preventDefault();
      const id = (e.target as HTMLElement).closest<HTMLElement>("[data-item]")?.dataset.item;
      const dot = () => id && vote(id, e.altKey ? -1 : 1);
      if (e.pointerType === "touch") tap.current = dot;
      else dot();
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
      setDrag({ mode: "pan", start: { x: e.clientX, y: e.clientY }, vp: { x: liveView.current.x, y: liveView.current.y } });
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
      const make = () => {
        add(tool, w);
        if (!e.shiftKey) setTool("select");
      };
      if (e.pointerType === "touch") tap.current = make;
      else make();
      return;
    }
    setSel(e.shiftKey ? sel : new Set());
    setDrag({ mode: "marquee", start: w, now: w, additive: e.shiftKey });
  };
  const onPointerMove = (e: React.PointerEvent) => {
    if (touches.current.has(e.pointerId)) touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (pinch.current) return liveView.move(movePinch(pinch.current, ...fingers()));
    if (!drag) return;
    const w = toWorld(e.clientX, e.clientY);
    if (drag.mode === "pan") liveView.move({ ...liveView.current, x: drag.vp.x + e.clientX - drag.start.x, y: drag.vp.y + e.clientY - drag.start.y });
    else if (drag.mode === "marquee" || drag.mode === "link") setDrag({ ...drag, now: w });
    else if (drag.mode === "pen") {
      const last = drag.points[drag.points.length - 1]!;
      if (Math.hypot(w.x - last.x, w.y - last.y) * liveView.current.zoom >= 2) setDrag({ mode: "pen", points: [...drag.points, w] });
    }
    else if (drag.mode === "move") {
      const dx = w.x - drag.start.x;
      const dy = w.y - drag.start.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2 / liveView.current.zoom) return;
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
    touchUp(e);
    const tapped = tap.current;
    tap.current = null;
    if (tapped) return void tapped();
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
      const s = strokeToItem(simplifyStroke(d.points, 400, 0.8 / liveView.current.zoom));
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
  /** The system took the pointer away (a system gesture, a pen that came near): nothing was meant by it. */
  const onPointerCancel = (e: React.PointerEvent) => {
    touchUp(e);
    tap.current = null;
    if (drag) cancelDrag();
  };
  /** Wheel and trackpad: Ctrl (or a pinch, which browsers report as Ctrl+wheel) zooms around the pointer, anything else pans. */
  const onWheel = (e: WheelEvent) => {
    const zooming = e.ctrlKey || e.metaKey;
    const target = e.target as HTMLElement;
    if (zooming) e.preventDefault(); // never the browser's own page zoom
    if (presentingRef.current !== null || target.closest(".b-comment-pop, .b-comments-panel")) return;
    if (!zooming && scrollsItself(target, stage.current!)) return; // long text in an open editor, a list
    e.preventDefault(); // nor "back" on a sideways swipe
    const r = stage.current!.getBoundingClientRect();
    if (zooming) {
      const { factor, notch } = wheelZoom(e.deltaY, e.deltaMode);
      if (notch) zoomAt(factor, e.clientX, e.clientY);
      else liveView.move(zoomAround(liveView.current, liveView.current.zoom * factor, e.clientX - r.left, e.clientY - r.top));
      return;
    }
    const line = e.deltaMode === 0 ? 1 : e.deltaMode === 1 ? 16 : r.height; // Firefox counts a mouse wheel in lines
    liveView.move({ ...liveView.current, x: liveView.current.x - e.deltaX * line, y: liveView.current.y - e.deltaY * line });
  };
  // React listens for "wheel" passively, which cannot stop the page zoom: listen on the canvas itself (it changes when the board loads)
  const wheel = useRef(onWheel);
  wheel.current = onWheel;
  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    const on = (e: WheelEvent) => wheel.current(e);
    el.addEventListener("wheel", on, { passive: false });
    return () => el.removeEventListener("wheel", on);
  });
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
    onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onDoubleClick,
  };
}
export type WithGestures = WithEditing & ReturnType<typeof useBoardGestures>;
