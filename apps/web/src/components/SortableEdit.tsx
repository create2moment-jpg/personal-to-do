import { closestCenter, DndContext, type DragEndEvent, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { layoutDrag } from "../lib/layoutEdit";
import { SortableContext, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import type { CSSProperties, ReactNode } from "react";

/**
 * A short list whose rows can be dragged into a new order (sidebar tabs and gadgets in edit mode). The rows keep their up / down buttons
 * for the keyboard; this adds the pointer. `onMove` gets the id and the index it was dropped at, within `ids`.
 */
export function SortableList({ ids, onMove, children }: { ids: string[]; onMove: (id: string, to: number) => void; children: ReactNode }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }));
  const end = (e: DragEndEvent) => {
    const over = e.over ? String(e.over.id) : null;
    if (!over || over === e.active.id) return;
    const to = ids.indexOf(over);
    if (to >= 0) onMove(String(e.active.id), to);
  };
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={() => (layoutDrag.active = true)} onDragCancel={() => (layoutDrag.active = false)} onDragEnd={(e) => ((layoutDrag.active = false), end(e))}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        {children}
      </SortableContext>
    </DndContext>
  );
}

/** Props for one draggable row: the whole row is the handle (the pointer listeners only, so the buttons inside stay buttons). */
export function useSortableRow(id: string) {
  const s = useSortable({ id });
  const style: CSSProperties = { transform: CSS.Translate.toString(s.transform), transition: s.transition, zIndex: s.isDragging ? 5 : undefined, position: "relative", touchAction: "none" };
  return { ref: s.setNodeRef, style, handle: s.listeners ?? {}, dragging: s.isDragging };
}
