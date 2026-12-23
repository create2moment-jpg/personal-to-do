import { useEffect, useRef, useState } from "react";
import { type BoardItem, type Box, bounds, inside, isBox, isPinned, kanbanDrop, newId, place, simplifyStroke, snap, strokeToItem, visibleBox } from "../../lib/board";
import { arrowShape, type End, isLoose, loosePoint, moveEnd, newArrow, type Point, type Side } from "../../lib/boardArrows";
import { copyItems, withArrowsBetween } from "../../lib/boardCopy";
import { type Guides, type Handle, resizeBox, snapMove } from "../../lib/boardGuides";
import { withGroups } from "../../lib/boardGroups";
import { makeRoom } from "../../lib/boardRoom";
import { geometryStep } from "../../lib/boardHistory";
import { movePinch, type Pinch, startPinch, wheelZoom, zoomAround } from "../../lib/boardZoom";
import { openLink } from "./FormattedText";
import type { WithEditing } from "./useBoardEditing";

/** Is the wheel over something on the canvas that scrolls its own content? */
function scrollsItself(from: Element, canvas: Element): boolean {
  for (let el: Element | null = from; el && el !== canvas; el = el.parentElement) if (el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(el).overflowY)) return true;
  return false;
}

/** Every loose end of an arrow lies in this frame: the arrow moves with it. */
const looseIn = (c: BoardItem, f: BoardItem) => [loosePoint(c, "from"), loosePoint(c, "to")].every((p) => !p || (p.x >= f.x && p.x <= f.x + f.w && p.y >= f.y && p.y <= f.y + f.h));

/** Pointer, wheel and double-click on the canvas. */
export function useBoardGestures(board: WithEditing) {
  const {
    ui, items, setItems, tool, setTool, sel, setSel, editing, setEditing, setCellBoth, drag, setDrag, gridSnap, penColor, setSaveState, stage, space, roomKey,
    history, screen, dragStart, itemsRef, votingRef, presentingRef, liveView, toWorld, zoomAt, sync, flush, commit, vote, topZ, add, addLinked, fitNew,
  } = board;
  /** What is in line with the item that is being moved or resized. */
  const [guides, setGuides] = useState<Guides | null>(null);
  /** What can be seen besides the items that move: looked up once, when the drag begins. */
  const othersNow = (moving: { has: (id: string) => boolean }): Box[] => {
    const seen = visibleBox(liveView.current, screen.w, screen.h);
    return itemsRef.current.filter((i) => isBox(i) && !moving.has(i.id) && i.x < seen.x + seen.w && i.x + i.w > seen.x && i.y < seen.y + seen.h && i.y + i.h > seen.y).map(({ x, y, w, h }) => ({ x, y, w, h }));
  };
  /** Ctrl (Cmd) while dragging: no snapping, for this once. */
  const snapTo = (e: React.PointerEvent, others: Box[]) => ({ others, near: 6 / liveView.current.zoom, on: gridSnap && !e.ctrlKey && !e.metaKey });
  // ---- two fingers on a touch screen: pinch to zoom, move both to pan
  const touches = useRef(new Map<number, { x: number; y: number }>());
  const pinch = useRef<Pinch | null>(null);
  /** What a tap does here (a dot, a new item): done when the finger is lifted, because a second finger may still make it a pinch. */
  const tap = useRef<(() => void) | null>(null);
  /** The link that was pressed: it opens when the pointer is lifted without having moved anything. */
  const pressed = useRef<string | null>(null);
  const fingers = () => {
    const r = stage.current!.getBoundingClientRect();
    const [a, b] = [...touches.current.values()].map((p) => ({ x: p.x - r.left, y: p.y - r.top }));
    return [a!, b!] as const;
  };
  /** Put the items a make-room drag was showing elsewhere back as they are stored; returns their new places. */
  const unroom = (d: Extract<NonNullable<typeof drag>, { mode: "room" }>) => {
    const was = new Map(d.base.map((i) => [i.id, i]));
    const next = d.axis ? makeRoom(d.base, d.axis, d.start[d.axis], d.by) : d.base;
    const moved = new Map(next.filter((i) => i !== was.get(i.id)).map((i) => [i.id, i]));
    const restored = itemsRef.current.map((i) => (moved.has(i.id) ? was.get(i.id)! : i));
    itemsRef.current = restored;
    setItems(restored);
    return moved;
  };
  /** Forget the drag that is running and put back what it had moved. */
  const cancelDrag = () => {
    setGuides(null);
    if (drag?.mode === "move" && drag.copies) setItems((cur) => cur.filter((i) => !drag.copies!.has(i.id)));
    else if (drag?.mode === "move" && drag.moved) setItems((cur) => cur.map((i) => (drag.origin.has(i.id) ? { ...i, ...drag.origin.get(i.id)! } : i)));
    else if (drag?.mode === "room") unroom(drag);
    else if (drag?.mode === "resize") setItems((cur) => cur.map((i) => (i.id === drag.id ? { ...i, ...drag.box } : i)));
    dragStart.current = null;
    setDrag(null);
  };
  /** The first finger, wherever it lands: the toolbars keep it from the board, but a second finger on an item is then a pinch, not a drag. */
  const onPointerDownCapture = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch" || !e.isPrimary) return;
    touches.current.clear(); // anything still noted was lifted unseen
    touches.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  /** A second finger went down: from here on it is a pinch. Returns true while one is running. */
  const touchDown = (e: React.PointerEvent) => {
    if (e.pointerType !== "touch") return false;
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
  /** The item under the pointer that an arrow can end on (an arrow lying on top of it is not in the way). */
  const targetAt = (e: React.PointerEvent, except: string | null) => {
    for (const el of document.elementsFromPoint(e.clientX, e.clientY)) {
      const id = el.closest<HTMLElement>("[data-item]")?.dataset.item;
      if (id && id !== except && itemsRef.current.some((i) => i.id === id && isBox(i))) return id;
    }
    return null;
  };
  /** The end of an arrow that is not being moved, when it is on an item: the other end cannot go there too. */
  const otherEnd = (id: string, end: End) => {
    const c = itemsRef.current.find((i) => i.id === id);
    return (end === "from" ? c?.to_id : c?.from_id) ?? null;
  };
  // ---- pointer handling
  const onPointerDown = (e: React.PointerEvent) => {
    pressed.current = null;
    if (touchDown(e)) return;
    if (editing) return;
    if (e.button === 2) return; // the right button opens the menu: it never drags or deselects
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
    const dot = (e.target as HTMLElement).closest<HTMLElement>("[data-dot]");
    if (dot) {
      setDrag({ mode: "link", from: dot.dataset.dotOf!, start: w, now: w, over: null, side: dot.dataset.dot as Side });
      return;
    }
    const grip = (e.target as HTMLElement).closest<HTMLElement>("[data-end]");
    if (grip) {
      setDrag({ mode: "end", id: grip.dataset.endOf!, end: grip.dataset.end as End, start: w, now: w, over: null });
      return;
    }
    if (tool === "pen") {
      setDrag({ mode: "pen", points: [w] });
      return;
    }
    // M held: a line goes on the board, also inside a frame
    if (roomKey.current && e.button === 0 && !handle && (!itemEl || itemEl.classList.contains("b-frame"))) {
      setDrag({ mode: "room", start: w, axis: null, by: 0, base: itemsRef.current });
      return;
    }
    if (handle) {
      const it = items.find((i) => i.id === handle.dataset.resize)!;
      setDrag({ mode: "resize", id: it.id, start: w, handle: (handle.dataset.side ?? "se") as Handle, keep: e.shiftKey !== (it.kind === "image"), box: { x: it.x, y: it.y, w: it.w, h: it.h }, others: othersNow(new Set([it.id])) });
      return;
    }
    if (itemEl) {
      const id = itemEl.dataset.item!;
      if (tool === "connector") {
        setDrag({ mode: "link", from: targetAt(e, null) ?? id, start: w, now: w, over: null });
        return;
      }
      if (e.button === 0 && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) pressed.current = target.closest("a[data-link]")?.getAttribute("href") ?? null;
      let next = sel;
      if (e.shiftKey) {
        next = new Set(sel);
        for (const m of withGroups([id], items)) if (sel.has(id)) next.delete(m);
          else next.add(m);
      } else if (e.ctrlKey || e.metaKey) next = new Set([id]); // one item of a group
      else if (!sel.has(id)) next = withGroups([id], items);
      setSel(next);
      // moving a frame carries what is inside it
      const moving = new Set(next);
      for (const id2 of next) {
        const f = items.find((i) => i.id === id2);
        if (f?.kind === "frame") for (const i of items) if (i.kind !== "frame" && (isBox(i) ? inside(f, i) : isLoose(i) && looseIn(i, f))) moving.add(i.id);
      }
      // pinned items stay where they are
      const origin = new Map(items.filter((i) => moving.has(i.id) && (isBox(i) || isLoose(i)) && !isPinned(i)).map((i) => [i.id, { x: i.x, y: i.y }]));
      setDrag({ mode: "move", start: w, origin, moved: false, box: null, others: [] });
      return;
    }
    // empty canvas
    if (tool === "connector") {
      setDrag({ mode: "link", from: w, start: w, now: w, over: null });
      return;
    }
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
    else if (drag.mode === "marquee") setDrag({ ...drag, now: w });
    else if (drag.mode === "room") {
      const dx = w.x - drag.start.x;
      const dy = w.y - drag.start.y;
      // which way the drag first goes decides the line, and it stays so
      const axis = drag.axis ?? (Math.max(Math.abs(dx), Math.abs(dy)) * liveView.current.zoom < 6 ? null : Math.abs(dx) >= Math.abs(dy) ? "x" : "y");
      if (!axis) return;
      const by = Math.max(0, snap(axis === "x" ? dx : dy, gridSnap && !e.ctrlKey && !e.metaKey));
      if (by === drag.by && axis === drag.axis) return;
      setDrag({ ...drag, axis, by });
      setItems(makeRoom(drag.base, axis, drag.start[axis], by));
    }
    else if (drag.mode === "link") setDrag({ ...drag, now: w, over: targetAt(e, typeof drag.from === "string" ? drag.from : null) });
    else if (drag.mode === "end") setDrag({ ...drag, now: w, over: targetAt(e, otherEnd(drag.id, drag.end)) });
    else if (drag.mode === "pen") {
      const last = drag.points[drag.points.length - 1]!;
      if (Math.hypot(w.x - last.x, w.y - last.y) * liveView.current.zoom >= 2) setDrag({ mode: "pen", points: [...drag.points, w] });
    }
    else if (drag.mode === "move") {
      const dx = w.x - drag.start.x;
      const dy = w.y - drag.start.y;
      if (!drag.moved && Math.abs(dx) + Math.abs(dy) < 2 / liveView.current.zoom) return;
      let d = drag;
      if (!drag.moved) {
        dragStart.current = itemsRef.current;
        const chosen = itemsRef.current.filter((i) => drag.origin.has(i.id));
        if (e.altKey && chosen.length) {
          // the copies move, the originals stay; nothing is stored before the drop
          const made = copyItems(withArrowsBetween(chosen, itemsRef.current), itemsRef.current, 0, 0).items;
          d = { ...drag, moved: true, copies: new Set(made.map((i) => i.id)), origin: new Map(made.map((i) => [i.id, { x: i.x, y: i.y }])), box: bounds(made), others: othersNow(new Set()) };
          setItems((cur) => [...cur, ...made]);
          setSel(d.copies!);
        } else d = { ...drag, moved: true, box: bounds(chosen), others: othersNow(drag.origin) };
        setDrag(d);
      }
      if (d.mode !== "move" || !d.box) return;
      // everything moves by the same distance, so what is moved together keeps its shape
      const r = snapMove({ ...d.box, x: d.box.x + dx, y: d.box.y + dy }, snapTo(e, d.others));
      const { origin } = d;
      setItems((cur) =>
        cur.map((i) => {
          const o = origin.get(i.id);
          return o ? { ...i, x: o.x + dx + r.dx, y: o.y + dy + r.dy } : i;
        }),
      );
      setGuides(r.guides);
    } else if (drag.mode === "resize") {
      const r = resizeBox(drag.box, drag.handle, w.x - drag.start.x, w.y - drag.start.y, snapTo(e, drag.others), drag.keep);
      setItems((cur) => cur.map((i) => (i.id === drag.id ? { ...i, ...r.box } : i)));
      setGuides(r.guides);
    }
  };
  const onPointerUp = (e: React.PointerEvent) => {
    touchUp(e);
    const tapped = tap.current;
    tap.current = null;
    if (tapped) return void tapped();
    const d = drag;
    setDrag(null);
    setGuides(null);
    if (!d) return;
    if (d.mode === "room") {
      const moved = unroom(d);
      if (moved.size) commit(itemsRef.current.map((i) => moved.get(i.id) ?? i)); // one step to undo
      return;
    }
    if (d.mode === "move" && !d.moved && pressed.current) openLink(pressed.current);
    if (d.mode === "move" && d.copies) {
      // the drop adds the copies where they are now: one step, with a kanban column making room
      const all = itemsRef.current;
      const snapped = kanbanDrop(all, d.origin);
      dragStart.current = null;
      itemsRef.current = all.filter((i) => !d.copies!.has(i.id));
      commit(place(all, snapped));
    } else if (d.mode === "move" && d.moved) {
      for (const id of d.origin.keys()) sync.up.add(id);
      setSaveState("dirty");
      // a card dropped in a kanban column snaps into its stack (part of the same undo step as the move)
      const snapped = kanbanDrop(itemsRef.current, d.origin);
      if (snapped.length) commit(place(itemsRef.current, snapped), { record: false });
      history.current.record(geometryStep(dragStart.current ?? itemsRef.current, itemsRef.current, new Set([...d.origin.keys(), ...snapped.map((p) => p.id)])));
      dragStart.current = null;
      flush();
    } else if (d.mode === "resize") {
      const now = itemsRef.current.find((i) => i.id === d.id);
      if (!now || (["x", "y", "w", "h"] as const).every((k) => now[k] === d.box[k])) return; // only clicked
      history.current.record(geometryStep(itemsRef.current.map((i) => (i.id === d.id ? { ...i, ...d.box } : i)), itemsRef.current, new Set([d.id])));
      sync.up.add(d.id);
      setSaveState("dirty");
      flush();
    } else if (d.mode === "marquee") {
      const x = Math.min(d.start.x, d.now.x);
      const y = Math.min(d.start.y, d.now.y);
      const box = { x, y, w: Math.abs(d.now.x - d.start.x), h: Math.abs(d.now.y - d.start.y) };
      if (box.w > 4 || box.h > 4) {
        const byId = new Map(items.map((i) => [i.id, i]));
        const holdsPoint = (p: Point) => p.x >= box.x && p.y >= box.y && p.x <= box.x + box.w && p.y <= box.y + box.h;
        const looseHit = (i: BoardItem) => {
          const s = isLoose(i) ? arrowShape(i, byId) : null;
          return !!s && holdsPoint(s.from) && holdsPoint(s.to);
        };
        const hit = items.filter((i) => looseHit(i) || (isBox(i) && i.x >= box.x && i.y >= box.y && i.x + i.w <= box.x + box.w && i.y + i.h <= box.y + box.h)).map((i) => i.id);
        setSel(withGroups([...(d.additive ? sel : []), ...hit], items));
      }
    } else if (d.mode === "pen") {
      if (d.points.length < 2) return;
      const s = strokeToItem(simplifyStroke(d.points, 400, 0.8 / liveView.current.zoom));
      const item: BoardItem = { id: newId(), kind: "drawing", ...s, z: topZ(), color: penColor, style: { vw: s.w, vh: s.h, stroke: 3 }, ref_type: null, ref_id: null, from_id: null, to_id: null };
      commit([...items, item]);
    } else if (d.mode === "link") {
      const w = toWorld(e.clientX, e.clientY);
      const far = Math.hypot(w.x - d.start.x, w.y - d.start.y) * liveView.current.zoom;
      if (d.side && far < 5) return addLinked(d.from as string, d.side);
      const to = targetAt(e, null);
      if (to === d.from || (!to && far < 12)) return; // back on the item it came from, or hardly moved: nothing was meant
      const c = newArrow(d.from, to ?? w, topZ());
      commit(fitNew([...itemsRef.current, c]));
      setSel(new Set([c.id]));
    } else if (d.mode === "end") {
      const w = toWorld(e.clientX, e.clientY);
      const c = itemsRef.current.find((i) => i.id === d.id);
      const far = Math.hypot(w.x - d.start.x, w.y - d.start.y) * liveView.current.zoom;
      if (c && far >= 3) commit(itemsRef.current.map((i) => (i === c ? moveEnd(c, d.end, targetAt(e, otherEnd(c.id, d.end)) ?? w) : i)));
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
    const id = under?.closest<HTMLElement>("[data-resize]")?.dataset.resize ?? under?.closest<HTMLElement>("[data-item]")?.dataset.item;
    if (!id) {
      add("sticky", toWorld(e.clientX, e.clientY));
      return;
    }
    const it = items.find((i) => i.id === id);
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
    guides, cancelDrag, onPointerDownCapture, onPointerDown, onPointerMove, onPointerUp, onPointerCancel, onDoubleClick,
  };
}
export type WithGestures = WithEditing & ReturnType<typeof useBoardGestures>;
