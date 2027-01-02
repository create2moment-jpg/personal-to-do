import { pressed } from "../lib/keymap";
import { useSortable } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { AlarmClock, CalendarClock, Clock, Flag, ListChecks, Lock, Repeat, Star, UserRound } from "lucide-react";
import type { CSSProperties, KeyboardEvent, ReactNode } from "react";
import type { Project, Task, TaskStatus } from "../lib/types";
import { startTaskDrag } from "../lib/drop";
import { describeRepeat } from "../lib/repeat";
import { DurationChip } from "./DurationPicker";
import { WithName } from "./with/WithName";
import { askWith } from "../lib/withStore";
import "../styles/prepare.css";
import { useBlockedIds } from "../lib/queries";
import { StatusMenu, WeekCard } from "./WeekCard";
import { cardState } from "../lib/weekModel";
import { KindBadge, TrailChip } from "./RoadmapParts";
import { addDays, cx, formatMinutes, friendlyDate, isoDay, relativeDay } from "../lib/util";

export interface TaskCardProps {
  task: Task;
  project?: Project;
  subtasks?: { done: number; total: number };
  starred?: boolean;
  onOpen: (id: string) => void;
  onToggleDone?: (task: Task) => void;
  onToggleStar?: (task: Task) => void;
  /** Offers a "Plan for…" day menu (Today, Tomorrow, or a later day) on the card. */
  onPlan?: (task: Task, day: string) => void;
  /** The days "Plan for…" offers (the week on screen); by default the next eight days from today. */
  planDays?: string[];
  showSchedule?: boolean;
  overlay?: boolean;
  dragging?: boolean;
  style?: CSSProperties;
  dragProps?: Record<string, unknown>;
  innerRef?: (el: HTMLElement | null) => void;
  /** "week": the Week view's state-aware card (see WeekCard). Everything below applies to it only. */
  look?: "week";
  density?: "comfortable" | "compact";
  /** Planned for a day before today and not done: tinted, with "overdue" in the meta line. */
  overdue?: boolean;
  /** Adds the small status menu (Planned / In progress / Blocked / Done) and the I / B keys. */
  onSetStatus?: (task: Task, status: TaskStatus) => void;
  /** A dot for work created this week. */
  newDot?: boolean;
  /** Extra line under the meta (a day, what blocks it). */
  foot?: ReactNode;
  /** Show every tag and the whole meta line (wide screens). */
  fullMeta?: boolean;
  /** Inside a cell of the Week's Lanes grid: one line, project colour on the edge, priority and estimate chips only. */
  lane?: boolean;
}

export function TaskCard(props: TaskCardProps) {
  const {
  task,
  project,
  subtasks,
  starred,
  onOpen,
  onToggleDone,
  onToggleStar,
  onPlan,
  planDays,
  showSchedule,
  overlay,
  dragging,
  style,
  dragProps,
  innerRef,
  onSetStatus,
  foot,
  } = props;
  const done = task.status === "done";
  const blocked = useBlockedIds().has(task.id);
  const today = isoDay();
  if (props.look === "week") return <WeekCard {...props} dependencyBlocked={blocked && !done} />;
  const { onKeyDown: dragKeyDown, ...restDrag } = (dragProps ?? {}) as { onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void };
  const late = !done && task.due_date !== null && task.due_date < today;
  const dueSoon = !done && task.due_date !== null && task.due_date >= today;

  return (
    <div
      ref={innerRef}
      style={style}
      className={cx("task-card", done && "done", starred && "top", overlay && "overlay", dragging && "dragging")}
      onClick={() => onOpen(task.id)}
      onKeyDown={(e) => {
        dragKeyDown?.(e); // Space picks the card up for keyboard drag/drop
        if (e.key === "Enter") onOpen(task.id);
        if (onToggleDone && pressed(e.nativeEvent, "task.done")) {
          e.preventDefault();
          onToggleDone(task);
        }
        // the keys of the status menu: in progress, blocked (again: back to planned)
        if (onSetStatus && !done && e.target === e.currentTarget) {
          if (pressed(e.nativeEvent, "task.progress")) (e.preventDefault(), onSetStatus(task, task.status === "in_progress" ? "planned" : "in_progress"));
          else if (pressed(e.nativeEvent, "task.blocked")) (e.preventDefault(), onSetStatus(task, task.status === "blocked" ? "planned" : "blocked"));
        }
      }}
      tabIndex={0}
      role="button"
      aria-label={`${task.title}${done ? " (done)" : ""}`}
      data-task-id={task.id}
      {...(dragProps ? {} : { draggable: true, onDragStart: (e: React.DragEvent) => startTaskDrag(e, task.id, task.title) })}
      {...restDrag}
    >
      {onToggleDone && (
        <input
          type="checkbox"
          className={cx("check", `p${task.priority}`)}
          checked={done}
          aria-label={done ? "Mark as not done" : "Mark as done"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleDone(task)}
        />
      )}
      <div className="t-main">
        <div className="t-title">{task.title}</div>
        <div className="t-meta">
          {task.timebox_start && (
            <span className="t-time" title={`Timeboxed at ${task.timebox_start}`}>
              <AlarmClock /> {task.timebox_start}
            </span>
          )}
          {task.priority < 4 && (
            <span className={`prio-flag p${task.priority}`} title={`Priority ${task.priority}`}>
              <Flag fill="currentColor" /> P{task.priority}
            </span>
          )}
          {!done && !overlay ? (
            <DurationChip task={task} />
          ) : task.estimate_minutes !== null && (
            <span title="Estimate">
              <Clock /> {task.actual_minutes > 0 ? `${formatMinutes(task.actual_minutes)} / ` : ""}
              {formatMinutes(task.estimate_minutes)}
            </span>
          )}
          {blocked && !done && !overlay && (
            <span className="t-blocked" title="Waiting for an unfinished task — open it to see which" aria-label="Waiting on an unfinished task">
              <Lock /> Waiting
            </span>
          )}
          {task.recurrence && (
            <span title={describeRepeat(task.recurrence)} aria-label={describeRepeat(task.recurrence)}>
              <Repeat />
            </span>
          )}
          {subtasks && subtasks.total > 0 && (
            <span title="Subtasks">
              <ListChecks /> {subtasks.done}/{subtasks.total}
            </span>
          )}
          {showSchedule && task.scheduled_date && (
            <span>
              <CalendarClock /> {relativeDay(task.scheduled_date, today)}
            </span>
          )}
          {(late || dueSoon) && (
            <span className={cx(late && "late")} title="Due date">
              <AlarmClock /> {late ? "Overdue · " : "Due "}
              {relativeDay(task.due_date!, today)}
            </span>
          )}
          <WithName task={task} />
          {task.kind !== "task" && <KindBadge kind={task.kind} />}
          {!overlay && <TrailChip task={task} />}
          {project && (
            <span className="project-pill">
              {project.emoji ? <span aria-hidden>{project.emoji}</span> : <span className="dot" style={{ background: project.color ?? "var(--text-3)" }} />}
              <span className="p-name">{project.name}</span>
            </span>
          )}
          {task.tags.slice(0, 3).map((t) => (
            <span key={t} className="t-tag">
              #{t}
            </span>
          ))}
        </div>
        {foot}
      </div>
      {onSetStatus && !done && !overlay && <StatusMenu task={task} state={cardState(task)} onSet={onSetStatus} onPlan={onPlan} />}
      {onPlan && !onSetStatus && !done && !overlay && (
        <select
          className="plan-for"
          aria-label={`Plan ${task.title} for…`}
          value=""
          {...{ onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onKeyDown: (e: KeyboardEvent<HTMLSelectElement>) => e.stopPropagation() }}
          onClick={(e) => e.stopPropagation()}
          onChange={(e) => e.target.value && onPlan(task, e.target.value)}
        >
          <option value="">Plan for…</option>
          {(planDays?.length ? planDays : Array.from({ length: 8 }, (_, i) => addDays(isoDay(), i))).map((d) => (
            <option key={d} value={d}>
              {d === isoDay() ? "Today" : d === addDays(isoDay(), 1) ? "Tomorrow" : friendlyDate(d)}
            </option>
          ))}
        </select>
      )}
      {(onToggleStar || (onToggleDone && !onSetStatus)) && !done && !overlay && (
        <div className="t-actions">
          {!onSetStatus && (
            <button
              type="button"
              className="btn icon sm ghost with-btn"
              aria-label={`With… (${task.title})`}
              title="With…"
              onPointerDown={(e) => e.stopPropagation()}
              onKeyDown={(e) => e.stopPropagation()}
              onClick={(e) => {
                e.stopPropagation();
                askWith(task);
              }}
            >
              <UserRound />
            </button>
          )}
          {onToggleStar && (
          <button
            className={cx("btn icon sm ghost", starred && "starred")}
            aria-label={starred ? "Remove from top priorities" : "Make top priority"}
            title={starred ? "Remove from top priorities" : "Make top priority"}
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              onToggleStar(task);
            }}
          >
            <Star fill={starred ? "currentColor" : "none"} />
          </button>
          )}
        </div>
      )}
    </div>
  );
}

/** Drag-and-drop wrapper (dnd-kit sortable: pointer, touch and keyboard). */
export function SortableTaskCard(props: TaskCardProps & { containerId: string }) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: props.task.id,
    data: { container: props.containerId, task: props.task },
  });
  return (
    <TaskCard
      {...props}
      innerRef={setNodeRef}
      dragging={isDragging}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      dragProps={{ ...attributes, ...listeners, tabIndex: 0, role: "button" }}
    />
  );
}
