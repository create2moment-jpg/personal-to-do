import { pressed } from "../lib/keymap";
import { AlarmClock, CalendarClock, ChevronDown, Lock, Repeat, ListChecks, UserRound } from "lucide-react";
import { useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent } from "react";
import { startTaskDrag } from "../lib/drop";
import { describeRepeat } from "../lib/repeat";
import type { Task, TaskStatus } from "../lib/types";
import { addDays, cx, formatMinutes, friendlyDate, isoDay, relativeDay } from "../lib/util";
import { cardState, dueChip, estimateText, tagSummary, type CardState } from "../lib/weekModel";
import { useWeekPrefs } from "../lib/weekPrefs";
import { EstimateSteps, useEstimateAdjust } from "./EstimateSteps";
import { CardBullets, useDescription } from "./CardBullets";
import { KindBadge, TrailChip } from "./RoadmapParts";
import { trailChip } from "../lib/roadmap";
import { useTrails } from "../lib/queries";
import { DurationChip } from "./DurationPicker";
import { WithName } from "./with/WithName";
import { askWith } from "../lib/withStore";
import type { TaskCardProps } from "./TaskCard";

const STATE_LABEL: Record<CardState, string> = { in_progress: "In progress", blocked: "Blocked", planned: "Planned", done: "Done" };
const NAME_SUFFIX: Partial<Record<CardState, string>> = { in_progress: " (in progress)", blocked: " (blocked)", done: " (done)" };
const SETTABLE: CardState[] = ["planned", "in_progress", "blocked", "done"];

/** The status icon: hollow circle (planned), half-filled (in progress), crossed ring (blocked), check (done). */
export function StateGlyph({ state, size = 14 }: { state: CardState | "new"; size?: number }) {
  const c = { width: size, height: size, viewBox: "0 0 16 16", "aria-hidden": true, focusable: false, style: { flex: "none" } } as const;
  if (state === "in_progress")
    return (
      <svg {...c}>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M8 1.8a6.2 6.2 0 0 1 0 12.4z" fill="currentColor" />
      </svg>
    );
  if (state === "blocked")
    return (
      <svg {...c}>
        <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
        <path d="M3.7 12.3 12.3 3.7" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      </svg>
    );
  if (state === "done")
    return (
      <svg {...c}>
        <circle cx="8" cy="8" r="6.2" fill="currentColor" />
        <path d="m5.2 8.2 2 2 3.6-4" fill="none" stroke="var(--surface)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      </svg>
    );
  if (state === "new")
    return (
      <svg {...c}>
        <circle cx="8" cy="8" r="4" fill="currentColor" />
      </svg>
    );
  return (
    <svg {...c}>
      <circle cx="8" cy="8" r="6.2" fill="none" stroke="currentColor" strokeWidth="1.6" />
    </svg>
  );
}

/** Small menu on a card that sets Planned / In progress / Blocked / Done. Positioned fixed so no scroll container clips it. */
export function StatusMenu({ task, state, onSet, onPlan }: { task: Task; state: CardState; onSet: (t: Task, s: TaskStatus) => void; onPlan?: (t: Task, day: string) => void }) {
  const [open, setOpen] = useState(false);
  const [later, setLater] = useState(false); // the further days of "Plan for"
  const [pos, setPos] = useState({ top: 0, left: 0 });
  const btn = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const id = useId();
  useLayoutEffect(() => {
    if (!open || !btn.current) return;
    const r = btn.current.getBoundingClientRect();
    const w = 168;
    const h = menu.current?.offsetHeight ?? 170;
    setPos({ top: Math.max(8, Math.min(r.bottom + 4, window.innerHeight - h - 8)), left: Math.max(8, Math.min(r.right - w, window.innerWidth - w - 8)) });
  }, [open, later]);
  useLayoutEffect(() => {
    if (open) menu.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    else setLater(false);
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !menu.current?.contains(e.target as Node) && !btn.current?.contains(e.target as Node) && setOpen(false);
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [open]);
  // a task still in the backlog is not "planned": none is checked, and "Planned" plans it
  const current = task.status === "backlog" ? null : state;
  const now = task.status === "backlog" ? "backlog" : STATE_LABEL[state].toLowerCase();
  const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation() };
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    e.stopPropagation();
    const items = [...(menu.current?.querySelectorAll<HTMLElement>('[role="menuitemradio"], [role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.preventDefault();
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(i + (e.key === "ArrowDown" ? 1 : -1) + items.length) % items.length]?.focus();
    }
  };
  return (
    <>
      <button
        ref={btn}
        type="button"
        className="wk-status-btn"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-label={`Change status of ${task.title}: now ${now}`}
        title="Change status"
        {...stop}
        onClick={(e) => {
          e.stopPropagation();
          setOpen((o) => !o);
        }}
        onKeyDown={(e) => e.stopPropagation()}
      >
        <ChevronDown />
      </button>
      {open && (
        <div ref={menu} id={id} role="menu" aria-label={`Status of ${task.title}`} className="wk-status-menu" style={{ top: pos.top, left: pos.left }} onKeyDown={key} {...stop} onClick={(e) => e.stopPropagation()}>
          {SETTABLE.map((s) => (
            <button
              key={s}
              type="button"
              role="menuitemradio"
              aria-checked={current === s}
              tabIndex={(current ?? "planned") === s ? 0 : -1}
              className={cx("wk-status-item", `st-${s}`)}
              onClick={() => {
                setOpen(false);
                if (current !== s) onSet(task, s);
                btn.current?.focus();
              }}
            >
              <StateGlyph state={s} />
              {STATE_LABEL[s]}
            </button>
          ))}
          <button
            type="button"
            role="menuitem"
            tabIndex={-1}
            className="wk-status-item"
            onClick={() => {
              setOpen(false);
              btn.current?.focus(); // where the focus comes back to
              askWith(task);
            }}
          >
            <UserRound />
            With…
          </button>
          {onPlan && (
            <div role="group" aria-label="Plan for" className="wk-status-plan">
              <span aria-hidden>Plan for</span>
              {Array.from({ length: later ? 8 : 2 }, (_, i) => addDays(isoDay(), i)).map((d, i) => (
                <button
                  key={d}
                  type="button"
                  role="menuitem"
                  tabIndex={-1}
                  className="wk-status-item"
                  onClick={() => {
                    setOpen(false);
                    onPlan(task, d);
                    btn.current?.focus();
                  }}
                >
                  <CalendarClock />
                  {i === 0 ? "Today" : i === 1 ? "Tomorrow" : friendlyDate(d)}
                </button>
              ))}
              {!later && (
                <button type="button" role="menuitem" tabIndex={-1} className="wk-status-item" onClick={() => setLater(true)}>
                  <ChevronDown />
                  Another day…
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

/** The Week view's card: state-aware, one idea per line (see docs/specs/week-view.md). Used through TaskCard's `look="week"`. */
export function WeekCard(p: TaskCardProps & { dependencyBlocked: boolean }) {
  const { task, project, subtasks, onOpen, onToggleDone, onPlan, planDays, overlay, dragging, style, dragProps, innerRef, density = "comfortable", overdue, onSetStatus, newDot, foot, fullMeta, showSchedule } = p;
  const state = cardState(task);
  const done = state === "done";
  const compact = density === "compact";
  const today = isoDay();
  const { onKeyDown: dragKeyDown, ...restDrag } = (dragProps ?? {}) as { onKeyDown?: (e: KeyboardEvent<HTMLDivElement>) => void };
  const edge = state === "blocked" ? "var(--orange)" : (project?.color ?? undefined);
  const due = done ? null : dueChip(task.due_date, today, addDays);
  const est = estimateText(task.estimate_minutes, task.actual_minutes, formatMinutes);
  const tags = tagSummary(task.tags, !!fullMeta);
  const descId = useId();
  const [prefs] = useWeekPrefs();
  const { desc, apply } = useDescription(task);
  const [adding, setAdding] = useState(false);
  const est_ = useEstimateAdjust(task);
  const shownTask = est_.value === task.estimate_minutes ? task : { ...task, estimate_minutes: est_.value };
  const bulletsOn = prefs.bullets && !compact && !done && !overlay;
  const name = `${task.title}${NAME_SUFFIX[state] ?? ""}`;
  const trail = trailChip(useTrails().data?.[task.id]);
  const styleVars = { ...style, ...(edge ? { "--edge": edge } : {}) } as CSSProperties;

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    dragKeyDown?.(e); // Space picks the card up for keyboard drag/drop
    if (e.target !== e.currentTarget) return;
    if (e.key === "Enter") onOpen(task.id);
    if ((e.key === "+" || e.key === "=" || e.key === "-" || e.key === "_") && !done && !overlay && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      est_.adjust(e.key === "+" || e.key === "=" ? 1 : -1);
    }
    if (bulletsOn && pressed(e.nativeEvent, "task.bullet")) {
      e.preventDefault();
      setAdding(true);
    }
    if (onToggleDone && pressed(e.nativeEvent, "task.done")) {
      e.preventDefault();
      onToggleDone(task);
    }
    // keyboard path to the status: I = in progress, B = blocked (again: back to planned)
    if (onSetStatus && !done) {
      if (pressed(e.nativeEvent, "task.progress")) (e.preventDefault(), onSetStatus(task, state === "in_progress" ? "planned" : "in_progress"));
      else if (pressed(e.nativeEvent, "task.blocked")) (e.preventDefault(), onSetStatus(task, state === "blocked" ? "planned" : "blocked"));
    }
  };

  return (
    <div
      ref={innerRef}
      style={styleVars}
      className={cx("task-card", "wk-card", `st-${state}`, done && "done", done && "wk-line", compact && "compact", overdue && !done && "overdue", overlay && "overlay", dragging && "dragging", !!project && "has-edge", p.lane && "wk-lane")}
      data-state={state}
      data-overdue={overdue && !done ? "true" : undefined}
      onClick={() => onOpen(task.id)}
      onKeyDown={onKey}
      tabIndex={0}
      role="button"
      aria-label={name}
      aria-describedby={overdue && !done ? descId : undefined}
      data-task-id={task.id}
      title={[task.title, p.lane && project ? project.name : "", p.lane && trail ? trail.text : ""].filter(Boolean).join(" · ")}
      {...(dragProps ? {} : { draggable: true, onDragStart: (e: React.DragEvent) => startTaskDrag(e, task.id, task.title) })}
      {...restDrag}
    >
      {overdue && !done && (
        <span id={descId} className="sr-only">
          Overdue
        </span>
      )}
      {onToggleDone ? (
        <input
          type="checkbox"
          className={cx("check", `p${task.priority}`, `st-${state}`)}
          checked={done}
          aria-label={done ? "Mark as not done" : "Mark as done"}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => e.stopPropagation()}
          onChange={() => onToggleDone(task)}
        />
      ) : (
        <span className={cx("wk-glyph", `st-${state}`)} aria-hidden>
          <StateGlyph state={state} size={16} />
        </span>
      )}
      <div className="t-main">
        <div className="t-title">{task.title}</div>
        {!done && (
          <div className="t-meta wk-meta">
            {state !== "planned" && (
              <span className={cx("wk-state", `st-${state}`)}>
                {state === "in_progress" ? "In progress" : "Blocked"}
              </span>
            )}
            {overdue && <span className="late wk-overdue">overdue</span>}
            {newDot && (
              <span className="wk-newdot" title="Created this week">
                <i aria-hidden />
                <span className="sr-only">New this week</span>
              </span>
            )}
            {task.timebox_start && (
              <span className="t-time" title={`Timeboxed at ${task.timebox_start}`}>
                <AlarmClock /> {task.timebox_start}
              </span>
            )}
            {task.priority < 4 && (
              <span className={`wk-prio p${task.priority}`} title={`Priority ${task.priority}`}>
                P{task.priority}
              </span>
            )}
            {!overlay ? (
              <>
                <DurationChip task={shownTask} />
                <EstimateSteps title={task.title} adjust={est_.adjust} step={est_.step} />
              </>
            ) : (
              est && (
                <span title="Estimate">
                  <span>{est}</span>
                </span>
              )
            )}
            {due && (
              <span className={cx(due === "overdue" && "late")} title={`Due ${friendlyDate(task.due_date!)}`}>
                <AlarmClock /> {due === "overdue" ? "Overdue · " : "Due "}
                {relativeDay(task.due_date!, today)}
              </span>
            )}
            {p.dependencyBlocked && !overlay && (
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
            {!p.lane && <WithName task={task} />}
            {task.kind !== "task" && <KindBadge kind={task.kind} />}
            {!compact && !p.lane && <TrailChip task={task} />}
            {project && !compact && (
              <span className="project-pill wk-project" title={project.name}>
                {project.emoji ? <span aria-hidden>{project.emoji}</span> : <span className="dot" style={{ background: project.color ?? "var(--text-3)" }} />}
                <span className="wk-ellipsis">{project.name}</span>
              </span>
            )}
            {!compact &&
              tags.shown.map((t) => (
                <span key={t} className="wk-tag">
                  #{t}
                </span>
              ))}
            {!compact && tags.more > 0 && (
              <span className="wk-tag" title={task.tags.slice(1).map((t) => `#${t}`).join(" ")}>
                +{tags.more}
              </span>
            )}
          </div>
        )}
        {!overlay && !done && <CardBullets task={task} desc={desc} apply={apply} adding={adding} setAdding={setAdding} show={bulletsOn} />}
        {foot}
      </div>
      {onPlan && !done && !overlay && (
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
      {onSetStatus && !done && !overlay && <StatusMenu task={task} state={state} onSet={onSetStatus} />}
    </div>
  );
}
