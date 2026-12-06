import { type CollisionDetection, closestCorners, type KeyboardCoordinateGetter, pointerWithin } from "@dnd-kit/core";
import { sortableKeyboardCoordinates } from "@dnd-kit/sortable";

/**
 * Keyboard drag across columns: ←/→ jump to the neighbouring droppable column
 * (any id in `columnIds`), ↑/↓ reorder within a column (dnd-kit default).
 */
export function columnCoordinates(columnIds: () => string[]): KeyboardCoordinateGetter {
  return (event, args) => {
    const { collisionRect, droppableRects, droppableContainers } = args.context;
    if ((event.code === "ArrowRight" || event.code === "ArrowLeft") && collisionRect) {
      event.preventDefault();
      const ids = columnIds();
      const right = event.code === "ArrowRight";
      const target = droppableContainers
        .getEnabled()
        .filter((c) => ids.includes(String(c.id)))
        .map((c) => droppableRects.get(c.id))
        .filter((r): r is NonNullable<typeof r> => !!r && (right ? r.left > collisionRect.left + 20 : r.left < collisionRect.left - 20))
        .sort((a, b) => Math.abs(a.left - collisionRect.left) - Math.abs(b.left - collisionRect.left))[0];
      return target ? { x: target.left + 8, y: target.top + 44 } : args.currentCoordinates;
    }
    return sortableKeyboardCoordinates(event, args);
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
      if (keyboard) return closestCorners(args);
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
  const tick = (left: number) => {
    const el = find();
    const active = document.activeElement;
    const lost = !active || active === document.body || !active.isConnected;
    if (el && el !== before && lost) {
      el.focus({ preventScroll: false });
      return;
    }
    if (el && el === before && lost && frames - left > 3) {
      el.focus({ preventScroll: false }); // it never remounted: focus fell to <body> all the same
      return;
    }
    if (!lost && active !== before) return; // the user went elsewhere
    if (left > 0) requestAnimationFrame(() => tick(left - 1));
  };
  requestAnimationFrame(() => tick(frames));
}
