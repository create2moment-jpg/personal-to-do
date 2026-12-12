import { useDroppable } from "@dnd-kit/core";
import { dragAccessibility } from "../lib/dnd";
import { cx } from "../lib/util";
import { LANE_LABEL, parseCellId } from "../lib/weekModel";

/** "Monday 7 December": what a screen reader says for a day column (not the raw ISO date). */
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
export const dayName = (iso: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  if (!m) return `Day ${iso}`;
  const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
  return `${DAY_NAMES[d.getUTCDay()]} ${d.getUTCDate()} ${MONTH_NAMES[d.getUTCMonth()]}`;
};

export const columnLabel = (id: string) => {
  const cell = parseCellId(id);
  if (cell) return `${dayName(cell.day)}, ${LANE_LABEL[cell.lane]}`;
  return id === "sprint-backlog" ? "Sprint backlog" : id === "backlog" ? "Backlog" : dayName(id);
};
export const DRAG_A11Y = dragAccessibility(columnLabel);

/**
 * A column that takes drops (a day, the backlog, the sprint backlog). A disabled one is not registered with dnd-kit at all:
 * a disabled droppable can still be "closest" to a drag, and the drop would then land on a neighbouring column.
 */
export function DayColumn({ id, className, disabled, innerRef, style, children }: { id: string; className?: string; disabled?: boolean; innerRef?: React.RefObject<HTMLElement | null>; style?: React.CSSProperties; children: React.ReactNode }) {
  const label = columnLabel(id);
  if (disabled)
    return (
      <section ref={innerRef as React.RefObject<HTMLElement>} className={cx("week-day", className)} aria-label={label} aria-disabled style={style}>
        {children}
      </section>
    );
  return (
    <DroppableColumn id={id} className={className} label={label} style={style}>
      {children}
    </DroppableColumn>
  );
}

function DroppableColumn({ id, className, label, style, children }: { id: string; className?: string; label: string; style?: React.CSSProperties; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id });
  return (
    <section ref={setNodeRef} className={cx("week-day", className)} aria-label={label} style={style} data-day={/^\d{4}-/.test(id) ? id : undefined}>
      {children}
    </section>
  );
}
