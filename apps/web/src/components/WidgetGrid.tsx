import { useDndMonitor, useDraggable, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from "@dnd-kit/core";
import { layoutDrag } from "../lib/layoutEdit";
import { EyeOff, GripVertical, Maximize2, Minimize2 } from "lucide-react";
import { type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEventHandler, type ReactNode, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { type Placement, arrangeForCols, COLS, compact, drawn, hideWidget, placeAt, ROW_SNAP, showWidget, type HeightOf, type Layout } from "../lib/layoutModel";
import { editDraft, useEditing, useLayout } from "../lib/layoutStore";
import { cx } from "../lib/util";
import type { WidgetDef } from "./widgetRegistry";

/**
 * A page's widgets on a 12-column grid. Each widget sits at (x, y) with a width in columns and a height in row steps, or fits its
 * content (the height is then measured). Below 1000 px of room the wide arrangement is derived for 6 columns, below 900 px of window
 * for one column, by reading order. In edit mode the frames can be dragged, resized, hidden and moved with the keyboard.
 */

const FIT_KEY = "ppos.layout.fit.v1";

function loadFit(page: string): Record<string, number> {
  try {
    const raw = JSON.parse(localStorage.getItem(FIT_KEY) ?? "{}") as Record<string, Record<string, number>>;
    return raw[page] ?? {};
  } catch {
    return {};
  }
}
function saveFit(page: string, v: Record<string, number>) {
  try {
    const raw = JSON.parse(localStorage.getItem(FIT_KEY) ?? "{}") as Record<string, Record<string, number>>;
    raw[page] = v;
    localStorage.setItem(FIT_KEY, JSON.stringify(raw));
  } catch {
    /* not remembered: the first paint measures again */
  }
}

export function colsFor(room: number, windowWidth: number): number {
  if (windowWidth < 900 || room < 640) return 1;
  return room < 860 ? 6 : COLS;
}

function useRoom(ref: React.RefObject<HTMLElement>) {
  const [room, setRoom] = useState(() => ref.current?.clientWidth ?? 0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => setRoom(el.clientWidth);
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, [ref]);
  return room;
}

function setPage(l: Layout, page: string, widgets: Placement[]): Layout {
  return { ...l, pages: { ...l.pages, [page]: { widgets } } };
}

export function WidgetGrid({ page, registry }: { page: string; registry: Record<string, WidgetDef> }) {
  const layout = useLayout();
  const editing = useEditing();
  const wrap = useRef<HTMLDivElement>(null);
  const room = useRoom(wrap);
  const [vw, setVw] = useState(() => window.innerWidth);
  useEffect(() => {
    const f = () => setVw(window.innerWidth);
    window.addEventListener("resize", f);
    return () => window.removeEventListener("resize", f);
  }, []);
  const realCols = room ? colsFor(room, vw) : COLS;
  // while editing the page is shown in 12 columns whenever there is room for them, so it can be edited; the bar says when the real page differs
  const cols = editing && room >= 480 && vw >= 900 ? COLS : realCols;
  const [fitH, setFitH] = useState(() => loadFit(page));
  const [metrics, setMetrics] = useState({ row: 16, gap: 16 });
  const [note, setNote] = useState("");
  const [drag, setDrag] = useState<{ id: string; kind: "move" | "resize"; edge: string; start: Placement[]; scroll: number; preview: Placement[]; dx: number; dy: number } | null>(null);

  useLayoutEffect(() => {
    const el = wrap.current;
    if (!el) return;
    const read = () => {
      const cs = getComputedStyle(el);
      const row = parseFloat(cs.gridAutoRows) || 16;
      const gap = parseFloat(cs.columnGap) || 16;
      setMetrics((m) => (m.row === row && m.gap === gap ? m : { row, gap }));
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const specs = registry;
  const hOf: HeightOf = useCallback((p) => (p.fit ? (fitH[p.id] ?? p.h) : p.h), [fitH]);
  const all = layout.pages[page]?.widgets ?? [];
  const visible = useMemo(() => drawn(layout, page, { tabs: [], pinnedTabs: [], gadgets: [], pages: { [page]: Object.values(specs) } }), [layout, page, specs]);
  const placed = useMemo(() => (cols >= COLS ? compact(visible, hOf) : arrangeForCols(visible, cols, hOf)), [visible, cols, hOf]);
  const shown = drag ? drag.preview : placed;
  const editable = editing && cols >= COLS;

  const onMeasure = useCallback(
    (id: string, px: number) => {
      const rows = px < 1 ? 0 : Math.ceil((px + metrics.gap - 0.5) / metrics.row);
      setFitH((prev) => {
        if (prev[id] === rows) return prev;
        const next = { ...prev, [id]: rows };
        saveFit(page, next);
        return next;
      });
    },
    [metrics, page],
  );

  /** The whole page's list with the visible widgets at the places they are drawn (heights measured), hidden and unknown ones kept. */
  const settled = useCallback((): Placement[] => {
    const pos = new Map(compact(visible, hOf).map((p) => [p.id, p]));
    return all.map((w) => {
      const p = pos.get(w.id);
      return p ? { ...p, h: p.fit ? hOf(p) : p.h } : w;
    });
  }, [all, visible, hOf]);

  const commit = useCallback(
    (next: Placement[]) => editDraft((l) => setPage(l, page, next.map((p) => (p.fit && !p.hidden ? { ...p, h: hOf(p) } : p)))),
    [page, hOf],
  );

  const opMove = (id: string, to: { x?: number; y?: number; w?: number; h?: number }, message: (p: Placement) => string) => {
    const spec = specs[id];
    const base = settled();
    const next = placeAt(base, id, to, spec, hOf);
    const me = next.find((p) => p.id === id)!;
    const fixed = to.h !== undefined ? next.map((p) => (p.id === id ? { ...p, fit: false } : p)) : next;
    commit(fixed);
    setNote(message(me));
  };

  /** Arrow Up / Down: trade places with the nearest widget above or below (one that shares a column with this one). */
  const swapWith = (p: Placement, dir: 1 | -1) => {
    const title = specs[p.id]!.title;
    const me = placed.find((q) => q.id === p.id) ?? p;
    const share = (q: Placement) => q.x < me.x + me.w && me.x < q.x + q.w;
    const others = placed.filter((q) => q.id !== me.id && share(q));
    const next = dir === 1 ? others.filter((q) => q.y > me.y).sort((a, b) => a.y - b.y)[0] : others.filter((q) => q.y < me.y).sort((a, b) => b.y - a.y)[0];
    if (!next) return void setNote(dir === 1 ? `${title} is already the lowest in its column.` : `${title} is already the highest in its column.`);
    const other = specs[next.id]!.title;
    opMove(p.id, { y: dir === 1 ? me.y + hOf(next) : next.y }, () => (dir === 1 ? `${title} moved below ${other}.` : `${title} moved above ${other}.`));
  };

  // Hiding a widget takes the focused element away: the next widget in reading order gets the focus (else the one
  // before it, else the edit bar).
  const focusAfterHide = useRef<{ id: string; scroll: boolean } | null>(null);
  // `scroll`: only a hide by keyboard brings that widget into view; after a click the page stays where it is
  const hide = (p: Placement, note: string, scroll: boolean) => {
    const order = [...shown].sort((a, b) => a.y - b.y || a.x - b.x);
    const i = order.findIndex((w) => w.id === p.id);
    focusAfterHide.current = { id: order[i + 1]?.id ?? order[i - 1]?.id ?? "", scroll };
    commit(hideWidget(settled(), p.id, hOf));
    setNote(note);
  };
  useLayoutEffect(() => {
    const next = focusAfterHide.current;
    if (next === null) return;
    focusAfterHide.current = null;
    (next.id ? wrap.current?.querySelector<HTMLElement>(`.lw[data-widget="${next.id}"]`) : document.querySelector<HTMLElement>(".edit-bar [data-first]"))?.focus({ preventScroll: !next.scroll });
  });

  const onKey = (e: ReactKeyboardEvent, p: Placement) => {
    if (!editable || (e.target as HTMLElement).closest("button, input, select")) return;
    const spec = specs[p.id]!;
    const h = hOf(p);
    const step = ROW_SNAP * 2;
    let handled = true;
    if (e.key === "Delete" || e.key === "Backspace") {
      hide(p, `${spec.title} hidden. It is in the tray of hidden widgets.`, true);
    } else if (e.shiftKey && e.key === "ArrowRight") opMove(p.id, { w: p.w + 1 }, (m) => `${spec.title} is now ${m.w} columns wide.`);
    else if (e.shiftKey && e.key === "ArrowLeft") opMove(p.id, { w: p.w - 1 }, (m) => `${spec.title} is now ${m.w} columns wide.`);
    else if (e.shiftKey && e.key === "ArrowDown") opMove(p.id, { h: h + step }, (m) => `${spec.title} is now ${m.h} rows tall.`);
    else if (e.shiftKey && e.key === "ArrowUp") opMove(p.id, { h: Math.max(spec.minH, h - step) }, (m) => `${spec.title} is now ${m.h} rows tall.`);
    else if (e.key === "ArrowRight") opMove(p.id, { x: p.x + 1 }, (m) => `${spec.title} moved to column ${m.x + 1}.`);
    else if (e.key === "ArrowLeft") opMove(p.id, { x: p.x - 1 }, (m) => `${spec.title} moved to column ${m.x + 1}.`);
    else if (e.key === "ArrowDown") swapWith(p, 1);
    else if (e.key === "ArrowUp") swapWith(p, -1);
    else handled = false;
    if (handled) {
      e.preventDefault();
      e.stopPropagation();
    }
  };

  /* ---- pointer drags (the page's own DndContext carries them; task drags ignore ids starting with "lw:") ---- */
  const grid = () => wrap.current!;
  const pitch = () => {
    const w = grid().clientWidth;
    const colPx = (w - metrics.gap * (COLS - 1)) / COLS;
    return colPx + metrics.gap;
  };
  const scroller = () => document.getElementById("main");

  const compute = (d: NonNullable<typeof drag>, dx: number, dy: number): Placement[] => {
    const cur = d.start.find((p) => p.id === d.id)!;
    const spec = specs[d.id]!;
    const sx = dx / pitch();
    const sy = (dy + ((scroller()?.scrollTop ?? 0) - d.scroll)) / metrics.row;
    const snap = (n: number) => Math.round(n / ROW_SNAP) * ROW_SNAP;
    if (d.kind === "move") return placeAt(d.start, d.id, { x: Math.round(cur.x + sx), y: Math.max(0, snap(cur.y + sy)) }, spec, hOf);
    const east = d.edge.includes("e");
    const south = d.edge.includes("s");
    const to: { w?: number; h?: number } = {};
    if (east) to.w = Math.max(spec.minW, Math.round(cur.w + sx));
    if (south) to.h = Math.max(spec.minH, snap(hOf(cur) + sy));
    const next = placeAt(d.start, d.id, to, spec, hOf);
    return south ? next.map((p) => (p.id === d.id ? { ...p, fit: false } : p)) : next;
  };

  useDndMonitor({
    onDragStart(e: DragStartEvent) {
      const id = String(e.active.id);
      if (!id.startsWith("lw:") || !editable) return;
      layoutDrag.active = true;
      const [, kind, wid, edge] = id.split(":");
      const start = settled();
      setDrag({ id: wid!, kind: kind as "move" | "resize", edge: edge ?? "", start, scroll: scroller()?.scrollTop ?? 0, preview: start.filter((p) => !p.hidden), dx: 0, dy: 0 });
    },
    onDragMove(e: DragMoveEvent) {
      if (!drag) return;
      const next = compute(drag, e.delta.x, e.delta.y);
      setDrag((d) => (d ? { ...d, preview: next.filter((p) => !p.hidden), dx: e.delta.x, dy: e.delta.y + ((scroller()?.scrollTop ?? 0) - d.scroll) } : d));
    },
    onDragEnd(e: DragEndEvent) {
      layoutDrag.active = false;
      if (!drag) return;
      const next = compute(drag, e.delta.x, e.delta.y);
      setDrag(null);
      commit(next);
      const me = next.find((p) => p.id === drag.id)!;
      setNote(`${specs[drag.id]!.title}: column ${me.x + 1}, row ${me.y + 1}, ${me.w} columns wide.`);
    },
    onDragCancel() {
      layoutDrag.active = false;
      setDrag(null);
    },
  });

  /** How far the dragged frame is from the slot it would drop into: it follows the pointer, the slot shows where it will land. */
  const liftOf = (p: Placement) => {
    if (!drag) return undefined;
    const from = barRows ? compact(drag.start.filter((q) => !q.hidden), tall) : drag.start;
    const start = from.find((q) => q.id === p.id) ?? p;
    return { x: drag.dx - (p.x - start.x) * pitch(), y: drag.dy - (p.y - start.y) * metrics.row };
  };

  // the other widgets slide to their new places instead of jumping (not with reduced motion)
  const seen = useRef(new Map<string, { x: number; y: number }>());
  useLayoutEffect(() => {
    const g = wrap.current;
    if (!g) return;
    const next = new Map<string, { x: number; y: number }>();
    const calm = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    g.querySelectorAll<HTMLElement>(":scope > .lw[data-widget]").forEach((el) => {
      const id = el.dataset.widget!;
      const pos = { x: el.offsetLeft, y: el.offsetTop };
      next.set(id, pos);
      const old = seen.current.get(id);
      if (old && editing && !calm && id !== drag?.id && (old.x !== pos.x || old.y !== pos.y) && el.animate) {
        el.animate([{ transform: `translate(${old.x - pos.x}px, ${old.y - pos.y}px)` }, { transform: "none" }], { duration: 180, easing: "cubic-bezier(0.2, 0.8, 0.2, 1)" });
      }
    });
    seen.current = next;
  });

  // In edit mode each frame gets room above it for its toolbar, so the toolbar covers none of the widget. This is how
  // the frames are drawn only: the places and heights that are edited and saved are those of the real page.
  const barRows = editable ? Math.ceil((BAR_PX * (vw >= 3200 ? 1.5 : vw >= 2560 ? 1.25 : 1)) / metrics.row) : 0;
  const tall = (p: Placement) => hOf(p) + (hOf(p) > 0 ? barRows : 0);
  const drawnAt = barRows ? compact(shown, tall) : shown;
  const bottom = drawnAt.reduce((m, p) => Math.max(m, p.y + tall(p)), 0);

  if (!placed.length && !editing) {
    return (
      <div className="lw-empty card" role="status">
        <p>Every widget on this page is hidden.</p>
        <p className="faint">Use “Edit layout” from the command menu (Ctrl+K) or Settings → Layouts to bring some back.</p>
      </div>
    );
  }

  return (
    <div
      ref={wrap}
      className={cx("lw-grid", editing && "editing", cols < COLS && "narrow")}
      data-cols={cols}
      data-real-cols={realCols}
      style={{ gridTemplateColumns: `repeat(${cols}, minmax(0, 1fr))`, minHeight: editing ? `calc(${bottom + 12} * var(--lrow))` : undefined } as CSSProperties}
    >
      {editing && cols >= COLS && (
        <div className="lw-guides" aria-hidden>
          {Array.from({ length: COLS }, (_, i) => (
            <i key={i} />
          ))}
        </div>
      )}
      {drag?.kind === "move" && drawnAt.some((p) => p.id === drag.id) && (
        <div className="lw-slot" aria-hidden style={cellStyle(drawnAt.find((p) => p.id === drag.id)!, cols, tall(drawnAt.find((p) => p.id === drag.id)!), barRows)} />
      )}
      {[...drawnAt].sort((a, b) => a.y - b.y || a.x - b.x).map((q) => {
        const p = shown.find((w) => w.id === q.id)!;
        const def = specs[p.id];
        if (!def) return null;
        const h = hOf(p);
        return (
          <Frame
            key={p.id}
            p={p}
            def={def}
            h={h}
            cell={cellStyle(q, cols, tall(p), barRows)}
            editing={editable}
            dragging={drag?.id === p.id}
            lift={drag?.kind === "move" && drag.id === p.id ? liftOf(q) : undefined}
            onMeasure={onMeasure}
            onHide={() => {
              hide(p, `${def.title} hidden.`, false);
            }}
            onToggleFit={() => {
              const base = settled();
              commit(base.map((w) => (w.id === p.id ? { ...w, fit: !p.fit, h: hOf(p) } : w)));
              setNote(p.fit ? `${def.title} now has a fixed height.` : `${def.title} now fits its content.`);
            }}
            onKeyDown={(e) => onKey(e, p)}
          >
            <def.component />
          </Frame>
        );
      })}
      <div className="sr-only" role="status" aria-live="polite">
        {note}
      </div>
    </div>
  );
}

/** Add a hidden widget back (used by the edit bar's tray). */
export function addWidgetToDraft(page: string, spec: WidgetDef, hOf?: HeightOf) {
  editDraft((l) => setPage(l, page, showWidget(l.pages[page]?.widgets ?? [], spec, hOf)));
}

/** The height of the edit toolbar and its gap, in px at the normal zoom. */
const BAR_PX = 30;

function cellStyle(p: Placement, cols: number, h: number, pad = 0): CSSProperties {
  const room: CSSProperties = pad && h > 0 ? { marginTop: `calc(${pad} * var(--lrow))` } : {};
  const area: CSSProperties = cols === 1 ? { gridColumn: "1 / -1", gridRow: `${p.y + 1} / span ${Math.max(1, h)}` } : { gridColumn: `${p.x + 1} / span ${Math.min(p.w, cols)}`, gridRow: `${p.y + 1} / span ${Math.max(1, h)}` };
  return { ...area, ...room };
}

function Frame({ p, def, h, cell, editing, dragging, lift, onMeasure, onHide, onToggleFit, onKeyDown, children }: { p: Placement; def: WidgetDef; h: number; cell: CSSProperties; editing: boolean; dragging: boolean; lift?: { x: number; y: number }; onMeasure: (id: string, px: number) => void; onHide: () => void; onToggleFit: () => void; onKeyDown: (e: ReactKeyboardEvent) => void; children: ReactNode }) {
  const empty = p.fit && h === 0;
  const style: CSSProperties = { ...cell, ...(lift ? { transform: `translate(${lift.x}px, ${lift.y}px)` } : null) };
  const Icon = def.icon;
  const frame = useRef<HTMLDivElement>(null);
  const [wb, setWb] = useState<"l" | "m" | "s" | "x">("l");
  useLayoutEffect(() => {
    const el = frame.current;
    if (!el) return;
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    const read = () => {
      const w = el.clientWidth / rem;
      setWb(w < 26 ? "x" : w < 38 ? "s" : w < 52 ? "m" : "l");
    };
    read();
    const ro = new ResizeObserver(read);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const move = useDraggable({ id: `lw:move:${p.id}`, disabled: !editing });
  const east = useDraggable({ id: `lw:resize:${p.id}:e`, disabled: !editing });
  const south = useDraggable({ id: `lw:resize:${p.id}:s`, disabled: !editing });
  const corner = useDraggable({ id: `lw:resize:${p.id}:se`, disabled: !editing });
  return (
    <div
      className={cx("lw", p.fit ? "fit" : "fixed", empty && "empty", editing && "editing", dragging && "is-dragging")}
      ref={frame}
      style={style}
      data-widget={p.id}
      data-wb={wb}
      tabIndex={editing ? 0 : undefined}
      role={editing ? "group" : undefined}
      aria-roledescription={editing ? "widget" : undefined}
      aria-label={editing ? `${def.title}, column ${p.x + 1}, row ${p.y + 1}, ${p.w} columns wide. Arrow keys move, Shift and arrow keys resize, Delete hides.` : undefined}
      onKeyDown={editing ? onKeyDown : undefined}
    >
      {editing && (
        <div className="lw-bar">
          <button type="button" className="lw-grip" ref={move.setNodeRef} onPointerDown={pd(move.listeners)} {...move.attributes} tabIndex={-1} aria-label={`Drag ${def.title}`} title="Drag to move">
            <GripVertical aria-hidden />
            <Icon aria-hidden />
            <span>{def.title}</span>
          </button>
          <span className="lw-size faint">
            {p.w} × {p.fit ? "fit" : h}
          </span>
          <button type="button" className="lw-btn" onClick={onToggleFit} aria-pressed={p.fit} title={p.fit ? "Height follows the content: click for a fixed height" : "Fixed height: click to fit the content"} aria-label={p.fit ? `${def.title}: switch to a fixed height` : `${def.title}: fit to its content`}>
            {p.fit ? <Minimize2 aria-hidden /> : <Maximize2 aria-hidden />}
          </button>
          <button type="button" className="lw-btn" onClick={onHide} title="Hide this widget" aria-label={`Hide ${def.title}`}>
            <EyeOff aria-hidden />
          </button>
        </div>
      )}
      <div className="lw-body" {...(editing ? ({ inert: "" } as object) : {})}>
        {p.fit ? (
          <Measured id={p.id} onMeasure={onMeasure}>
            {children}
          </Measured>
        ) : (
          <div className="lw-inner">{children}</div>
        )}
      </div>
      {editing && (
        <>
          <span className="lw-rs lw-rs-e" ref={east.setNodeRef} onPointerDown={pd(east.listeners)} aria-hidden title="Drag to change the width" />
          <span className="lw-rs lw-rs-s" ref={south.setNodeRef} onPointerDown={pd(south.listeners)} aria-hidden title="Drag to change the height" />
          <span className="lw-rs lw-rs-se" ref={corner.setNodeRef} onPointerDown={pd(corner.listeners)} aria-hidden title="Drag to resize" />
        </>
      )}
    </div>
  );
}

/** Only the pointer part of dnd-kit's listeners: the keyboard belongs to the frame (arrows move, Shift resizes). */
const pd = (l: unknown) => (l as { onPointerDown?: PointerEventHandler<HTMLElement> } | undefined)?.onPointerDown;

function Measured({ id, onMeasure, children }: { id: string; onMeasure: (id: string, px: number) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const cb = useRef(onMeasure);
  cb.current = onMeasure;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    cb.current(id, el.getBoundingClientRect().height);
    const ro = new ResizeObserver(() => cb.current(id, el.getBoundingClientRect().height));
    ro.observe(el);
    return () => ro.disconnect();
  }, [id]);
  return (
    <div ref={ref} className="lw-inner">
      {children}
    </div>
  );
}

