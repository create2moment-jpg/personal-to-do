import { type Announcements, type CollisionDetection, closestCorners, type KeyboardCoordinateGetter, type Over, pointerWithin, type ScreenReaderInstructions } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";
import { cellId, LANES, parseCellId } from "./weekModel";

/**
 * Keyboard drag across columns: ←/→ go to the previous/next column in page (DOM) order, whatever
 * its geometry (a tray under or beside the days is just another column), ↑/↓ reorder within a
 * column (dnd-kit default). `columnIds` names the droppables that count as columns.
 */
export function columnCoordinates(columnIds: () => string[]): KeyboardCoordinateGetter {
  return (event, args) => {
    const { droppableRects, droppableContainers, active, over } = args.context;
    if (event.code === "ArrowRight" || event.code === "ArrowLeft") {
      event.preventDefault();
      const ids = columnIds();
      const cols = droppableContainers
        .getEnabled()
        .filter((c) => ids.includes(String(c.id)) && c.node.current && droppableRects.get(c.id))
        .sort((a, b) => (a.node.current!.compareDocumentPosition(b.node.current!) & Node.DOCUMENT_POSITION_FOLLOWING ? -1 : 1));
      // The column the drag is over now (an item inside it counts), else the one it started in.
      const within = (id: unknown) => {
        const el = id == null ? null : droppableContainers.get(id as string)?.node.current;
        return el ? cols.findIndex((c) => c.node.current === el || c.node.current!.contains(el)) : -1;
      };
      let idx = within(over?.id);
      if (idx < 0) idx = within(active?.id);
      if (idx < 0) idx = cols.findIndex((c) => c.id === active?.data.current?.sortable?.containerId);
      const target = cols[idx + (event.code === "ArrowRight" ? 1 : -1)];
      const rect = target && droppableRects.get(target.id);
      return rect ? { x: rect.left + 8, y: rect.top + 44 } : args.currentCoordinates;
    }
    return sortableKeyboardCoordinates(event, args);
  };
}

/**
 * Keyboard drag over the Lanes grid: ←/→ move to the same row of the previous/next day, ↑/↓ to the row above/below on the same
 * day. From outside the grid (the tray) the first arrow lands on today's Planned cell (or the first day shown).
 */
export function laneCoordinates(days: () => string[], today: () => string): KeyboardCoordinateGetter {
  return (event, args) => {
    const arrows = ["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"];
    if (!arrows.includes(event.code)) return undefined;
    event.preventDefault();
    const { droppableRects, active, over } = args.context;
    const ds = days();
    if (!ds.length) return args.currentCoordinates;
    const fromData = (o: { data: { current?: Record<string, unknown> } } | null | undefined) => parseCellId(String(o?.data.current?.container ?? ""));
    const cur = parseCellId(String(over?.id ?? "")) ?? fromData(over) ?? fromData(active);
    let day = cur?.day ?? (ds.includes(today()) ? today() : ds[0]!);
    let lane = LANES.indexOf(cur?.lane ?? "planned");
    if (cur) {
      let di = ds.indexOf(day);
      if (event.code === "ArrowRight") di = Math.min(ds.length - 1, di + 1);
      if (event.code === "ArrowLeft") di = Math.max(0, di - 1);
      if (event.code === "ArrowDown") lane = Math.min(LANES.length - 1, lane + 1);
      if (event.code === "ArrowUp") lane = Math.max(0, lane - 1);
      day = ds[Math.max(0, di)] ?? day;
    }
    const rect = droppableRects.get(cellId(day, LANES[lane]!));
    return rect ? { x: rect.left + 16, y: rect.top + 28 } : args.currentCoordinates;
  };
}

/**
 * Collision strategy chosen by input: pointer drags drop where the pointer is (so a wide card lands
 * on the narrow column under the cursor) and a pointer released over no column does nothing: there
 * is no "nearest column" guess, because a clumsy drop must never complete or move work. Keyboard
 * drags use geometry, because dnd-kit has no live pointer position for them.
 * Call `track(event.activatorEvent)` from onDragStart. `deadZone` names an element that accepts no
 * drops (a drop there does nothing).
 */
export function inputAwareCollision(deadZone?: () => Element | null): { detect: CollisionDetection; track: (e: Event) => void; wasKeyboard: () => boolean } {
  let keyboard = false;
  return {
    wasKeyboard: () => keyboard,
    track: (e) => {
      keyboard = e instanceof KeyboardEvent;
    },
    detect: (args) => {
      if (keyboard) {
        // The keyboard moves the card's top-left corner into the target column; a wide card must land
        // in the column that corner is in, not in a bigger neighbour whose corners happen to be closer.
        const r = args.collisionRect;
        const hits = r ? pointerWithin({ ...args, pointerCoordinates: { x: r.left + 4, y: r.top + 4 } }) : [];
        return hits.length ? hits : closestCorners(args);
      }
      const dead = deadZone?.()?.getBoundingClientRect();
      const p = args.pointerCoordinates;
      if (dead && p && p.x >= dead.left && p.x <= dead.right && p.y >= dead.top && p.y <= dead.bottom) return [];
      return pointerWithin(args);
    },
  };
}

/**
 * After a keyboard drag the card remounts in its new place (often after the server answered), so
 * focus falls to <body>. Call this when the drag ends: it waits (one animation frame at a time,
 * for about two seconds) until the card is a new element, then gives it focus. Focus the user
 * moved elsewhere in the meantime is left alone.
 */
export function refocusCard(id: string, frames = 120) {
  const find = () => document.querySelector<HTMLElement>(`[data-task-id="${CSS.escape(id)}"]`);
  const before = find();
  let given: HTMLElement | null = null; // the card we gave focus to: watched for a short while (it can remount once more)
  let settled = 0;
  const tick = (left: number) => {
    const el = find();
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (given) {
      // The list re-renders when the server answers (moving out of a tray remounts the card): focus follows it.
      if (lost && el) {
        el.focus({ preventScroll: false });
        given = el;
      } else if (!lost && active !== given && active !== el) return; // the user went elsewhere
      if (++settled < 45) requestAnimationFrame(() => tick(left - 1));
      return;
    }
    if (el && el !== before && lost) {
      el.focus({ preventScroll: false });
      given = el;
    } else if (el && el === before && lost && frames - left > 3) {
      el.focus({ preventScroll: false }); // it never remounted: focus fell to <body> all the same
      given = el;
    } else if (!lost && active !== before) return; // the user went elsewhere
    if (given || left > 0) requestAnimationFrame(() => tick(left - 1));
  };
  requestAnimationFrame(() => tick(frames));
}

/**
 * What a screen reader hears during a drag: the task's title and the column's name ("Moved “Draft
 * ADR” over Tuesday 8 December"), never dnd-kit's default ids. ``columnName`` names a column id.
 */
export function dragAccessibility(columnName: (columnId: string) => string): { announcements: Announcements; screenReaderInstructions: ScreenReaderInstructions } {
  const titleOf = (a: { data: { current?: Record<string, unknown> } }) => `“${(a.data.current?.task as { title?: string } | undefined)?.title ?? "task"}”`;
  const columnOf = (o: Over | null | undefined): string | null => {
    if (!o) return null;
    const d = o.data.current as { container?: string; sortable?: { containerId?: string } } | undefined;
    return columnName(String(d?.container ?? d?.sortable?.containerId ?? o.id));
  };
  return {
    announcements: {
      onDragStart: ({ active }) => `Picked up ${titleOf(active)}.`,
      onDragOver: ({ active, over }) => (over ? `${titleOf(active)} is over ${columnOf(over)}.` : `${titleOf(active)} is not over a column.`),
      onDragEnd: ({ active, over }) => (over ? `Dropped ${titleOf(active)} on ${columnOf(over)}.` : `Dropped ${titleOf(active)}; nothing changed.`),
      onDragCancel: ({ active }) => `Cancelled; ${titleOf(active)} stays where it was.`,
    },
    screenReaderInstructions: {
      draggable: "To move this task, press space or enter. Use the arrow keys to move it between columns or up and down, press space or enter to drop it, or escape to cancel.",
    },
  };
}
