import { EstimateSteps, useEstimateAdjust } from "./EstimateSteps";
import { useDraggable, useDroppable } from "@dnd-kit/core";
import { ArrowRight, ChevronDown, Search } from "lucide-react";
import type { ReactNode } from "react";
import type { Project, Task, Week } from "../lib/types";
import { cx, formatMinutes } from "../lib/util";
import { clampTray, TRAY_REM } from "../lib/weekModel";
import { type Segment } from "../lib/weekPrefs";
import type { TopicsData } from "./WeekTopics";
import { StateGlyph } from "./WeekCard";

const SEGMENT_LABEL: Record<Segment, string> = { new: "New", sprint: "Sprint", in_progress: "In progress", blocked: "Blocked", done: "Done" };

export interface TrayProps {
  week: Week;
  data: TopicsData;
  q: string;
  setQ: (q: string) => void;
  segment: Segment;
  /** The segments that are shown (the "Show" menu can hide some). */
  segments: Segment[];
  setSegment: (s: Segment) => void;
  open: boolean;
  setOpen: (o: boolean) => void;
  heightRem: number;
  setHeightRem: (n: number) => void;
  projectOf: (t: Task) => Project | undefined;
  openTask: (id: string) => void;
  over: boolean;
  dragging: boolean;
  openBacklog: () => void;
  /** The "Roll unfinished" action sits at the end of the tray header. */
  actions?: ReactNode;
}

/** A topic as a compact chip: priority dot, title, estimate. Draggable onto any cell of the grid to plan it on that day with that status. */
function Chip({ task, project, openTask }: { task: Task; project?: Project; openTask: (id: string) => void }) {
  const { attributes, listeners, setNodeRef, isDragging } = useDraggable({ id: `chip:${task.id}`, data: { task, container: "backlog", chip: true } });
  const est = useEstimateAdjust(task);
  const state = task.status === "blocked" ? "blocked" : task.status === "in_progress" ? "in_progress" : task.status === "done" ? "done" : null;
  const { onKeyDown, ...rest } = (listeners ?? {}) as { onKeyDown?: (e: React.KeyboardEvent<HTMLElement>) => void } & Record<string, unknown>;
  return (
    <div
      ref={setNodeRef}
      {...attributes}
      {...rest}
      role="button"
      tabIndex={0}
      className={cx("wkt-chip", `p${task.priority}`, state && `st-${state}`, isDragging && "dragging", !!project && "has-edge")}
      style={project?.color ? ({ "--edge": project.color } as React.CSSProperties) : undefined}
      data-task-id={task.id}
      aria-label={`${task.title}${state === "blocked" ? " (blocked)" : state === "in_progress" ? " (in progress)" : state === "done" ? " (done)" : ""}${task.estimate_minutes ? `, ${formatMinutes(task.estimate_minutes)}` : ""}`}
      title={project ? `${task.title} · ${project.name}` : task.title}
      onClick={() => openTask(task.id)}
      onKeyDown={(e) => {
        onKeyDown?.(e); // Space picks the chip up for a keyboard drag
        if (e.key === "Enter" && e.target === e.currentTarget) openTask(task.id);
        if (e.target === e.currentTarget && task.status !== "done" && !e.metaKey && !e.ctrlKey && !e.altKey && ["+", "=", "-", "_"].includes(e.key)) {
          e.preventDefault();
          est.adjust(e.key === "+" || e.key === "=" ? 1 : -1);
        }
      }}
    >
      {state ? <StateGlyph state={state} size={12} /> : task.priority < 4 ? <i className="wkt-dot" aria-hidden /> : null}
      <span className="wkt-title">{task.title}</span>
      {task.priority < 4 && <span className={`wk-prio p${task.priority}`}>P{task.priority}</span>}
      {est.value ? <span className="wkt-est">{formatMinutes(est.value)}</span> : null}
      {task.status !== "done" && <EstimateSteps title={task.title} adjust={est.adjust} step={est.step} />}
    </div>
  );
}

/**
 * The tray under the Lanes grid: every list of the Topics panel (New, Sprint, In progress, Blocked, Done) as chips that wrap over
 * several rows, searchable, full width, collapsible and as tall as you make it. It is also a drop target: a card dropped here
 * goes back to the backlog.
 */
export function WeekTray(p: TrayProps) {
  const { setNodeRef } = useDroppable({ id: "backlog" });
  const { data, week } = p;
  const counts: Record<Segment, number> = { new: data.backlogTotal, sprint: week.sprint_backlog.length, in_progress: data.inProgress.length, blocked: data.blocked.length, done: data.done.length };
  const list: Record<Segment, Task[]> = { new: data.backlog, sprint: week.sprint_backlog, in_progress: data.inProgress, blocked: data.blocked, done: data.done };
  const shown = list[p.segment];
  const more = p.segment === "new" ? Math.max(0, counts.new - data.backlog.length) : 0;
  const empty = p.segment === "new" ? (p.q ? "No match" : "Backlog is clear") : p.segment === "sprint" ? (week.sprint ? "Everything in the sprint is scheduled" : "No sprint this week") : p.segment === "done" ? "Nothing finished yet this week" : p.segment === "blocked" ? "Nothing is blocked" : "Nothing in progress";

  const startResize = (e: React.PointerEvent<HTMLDivElement>) => {
    e.preventDefault();
    const el = e.currentTarget;
    el.setPointerCapture(e.pointerId);
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    const y0 = e.clientY;
    const h0 = p.heightRem;
    const move = (ev: PointerEvent) => p.setHeightRem(clampTray(h0 + (y0 - ev.clientY) / rem));
    const end = () => {
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerup", end);
      el.removeEventListener("pointercancel", end);
    };
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerup", end);
    el.addEventListener("pointercancel", end);
  };

  return (
    <section ref={setNodeRef} className={cx("wkt", p.open && "open", p.over && p.dragging && "drop-active")} aria-label="Unscheduled work" style={{ "--wkt-h": `${p.heightRem}rem` } as React.CSSProperties}>
      {p.open && (
        <div
          className="wkt-resize"
          role="separator"
          aria-orientation="horizontal"
          aria-label="Resize the tray"
          aria-valuemin={TRAY_REM.min}
          aria-valuemax={TRAY_REM.max}
          aria-valuenow={p.heightRem}
          title="Drag to resize the tray. Double-click to reset."
          tabIndex={0}
          onPointerDown={startResize}
          onDoubleClick={() => p.setHeightRem(TRAY_REM.def)}
          onKeyDown={(e) => {
            if (e.key === "ArrowUp" || e.key === "ArrowDown") {
              e.preventDefault();
              p.setHeightRem(clampTray(p.heightRem + (e.key === "ArrowUp" ? 1 : -1)));
            }
          }}
        >
          <span aria-hidden />
        </div>
      )}
      <div className="wkt-head">
        <button type="button" className="wkt-toggle" aria-expanded={p.open} aria-controls="week-tray" onClick={() => p.setOpen(!p.open)} title={p.open ? "Collapse the tray" : "Open the tray"}>
          <ChevronDown className={cx(!p.open && "closed")} aria-hidden />
          <span className="wkt-title-h">Unscheduled</span>
          <span className="count">{counts.new}</span>
        </button>
        <div className="topics-seg" role="group" aria-label="Topics">
          {p.segments.map((s) => (
            <button
              key={s}
              type="button"
              className={cx("seg", `k-${s}`)}
              aria-pressed={p.segment === s}
              onClick={() => {
                p.setSegment(s);
                if (!p.open) p.setOpen(true);
              }}
            >
              <span>{SEGMENT_LABEL[s]}</span>
              <span className="count">{counts[s]}</span>
            </button>
          ))}
        </div>
        {p.segment === "new" && (
          <label className="search-input wkt-search">
            <Search aria-hidden />
            <input className="input" value={p.q} placeholder="Search new topics" aria-label="Search new topics" onChange={(e) => p.setQ(e.target.value)} />
          </label>
        )}
        <span className="wkt-hint faint">Drag a chip onto a day and row to plan it there.</span>
        <span className="wkt-actions">{p.actions}</span>
      </div>
      {p.open && (
        <div className="wkt-body" id="week-tray">
          {shown.length === 0 ? <div className="column-empty">{empty}</div> : shown.map((t) => <Chip key={t.id} task={t} project={p.projectOf(t)} openTask={p.openTask} />)}
          {more > 0 && (
            <button type="button" className="btn sm ghost wkt-more" onClick={p.openBacklog}>
              +{more} more in the Backlog <ArrowRight />
            </button>
          )}
        </div>
      )}
    </section>
  );
}
