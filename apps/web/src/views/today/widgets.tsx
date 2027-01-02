import { SortableContext, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { useQuery } from "@tanstack/react-query";
import { AnimatePresence, motion } from "framer-motion";
import {
  AlertTriangle,
  LayoutDashboard,
  ArrowRight,
  BookOpen,
  
  
  CalendarCheck2,
  ChevronLeft,
  ChevronRight,
  CircleCheckBig,
  Gauge,
  Inbox,
  MoonStar, CalendarClock, CalendarRange } from "lucide-react";
import { toast } from "sonner";
import { DayTimeline } from "../../components/DayTimeline";
import {  ProgressRing, StatusDot } from "../../components/primitives";
import { api } from "../../lib/api";
import { comingSoon, dialogueArg } from "../../lib/dialogues";
import {  bulkMove } from "../../lib/bulk";
import { plural, undoRollOver } from "../../lib/rollover";
import { invalidateTasks, useRenewals } from "../../lib/queries";
import { dueNow, leftLabel } from "../../lib/renewals";
import { useUi } from "../../lib/ui-store";
import { useFirstThen } from "../../lib/useFirstThen";
import { addDays, cx, dateFromIso, formatMinutes, friendlyDate, greeting,    prettyDay } from "../../lib/util";
import "../../styles/planning.css";
import { errorText } from "../../lib/errors";

import { AddRow, CapacityInput, DroppableColumn, DroppablePanel, GettingStarted, ObjectiveInput, ReviewCard, TodayMeetings } from "./parts";
import { beginLayoutEdit } from "../../lib/layoutEdit";
import { COLUMNS, COLUMN_EMPTY, COLUMN_LABEL, useTodayCtx } from "./ctx";

/** The Today page's widgets. Each is one component; the registry (components/widgetRegistry.tsx) lists them for the layout grid. */

/** A review or dialogue within two weeks: its title and day, nothing of what is in it. */
function DialoguesSoon() {
  const ui = useUi();
  const { data: all = [] } = useQuery({ queryKey: ["dialogues"], queryFn: api.dialogues, staleTime: 30_000 });
  const soon = comingSoon(all);
  if (!soon.length) return null;
  return (
    <div className="hero-dialogues">
      {soon.map((d) => (
        <button key={d.id} type="button" className="chip" onClick={() => ui.navigate("reviews", dialogueArg(d.id))}>
          <CalendarRange aria-hidden /> {d.title} · {friendlyDate(d.day)} · prepare
        </button>
      ))}
    </div>
  );
}

/** What ran out or is about to (Renewals): one chip, the first by name and the rest as a number, so the day keeps its room. */
function RenewalsSoon() {
  const ui = useUi();
  const due = dueNow(useRenewals().data ?? []);
  const [first] = due;
  if (!first) return null;
  return (
    <div className="hero-dialogues">
      <button type="button" className={cx("chip", first.state === "over" ? "red" : "orange")} onClick={() => ui.navigate("renewals")}>
        <CalendarClock aria-hidden /> {first.name} {first.days_left < 0 ? "ran out" : "runs out"} {leftLabel(first.days_left)}
        {due.length > 1 && ` · ${due.length - 1} more`}
      </button>
    </div>
  );
}

/** A part of the date in the browser's language, on the page's own day (no time zone involved). */
const dayPart = (iso: string, options: Intl.DateTimeFormatOptions) => dateFromIso(iso).toLocaleDateString(undefined, options);

export function HeroWidget() {
  const { day, setDay, isToday, clockDay, data, settings, doneCount, topLevel, progress, dayOff, loadPct, emptyWorkspace } = useTodayCtx();
  const plan = data.plan;
  const cap = data.capacity;
  return (
    <>
      <header className="hero">
        <div className="hero-day">
          <h1 className="hero-title" aria-label={prettyDay(day)}>
            <span className="hero-weekday">{dayPart(day, { weekday: "long" })}</span>
            <span className="hero-date">{dayPart(day, { month: "short", day: "numeric" })}</span>
          </h1>
          <div className="hero-nav">
            <button className="btn icon sm ghost" aria-label="Previous day" onClick={() => setDay(addDays(day, -1))}>
              <ChevronLeft />
            </button>
            <button className="btn icon sm ghost" aria-label="Next day" onClick={() => setDay(addDays(day, 1))}>
              <ChevronRight />
            </button>
          </div>
          {!isToday && (
            <button className="btn sm ghost hero-back" onClick={() => setDay(clockDay)}>
              Back to today
            </button>
          )}
        </div>
        <div className="hero-aim">
          <div className="hero-greeting">
            {isToday ? greeting() : "Planning"}
            <button type="button" className="btn icon sm ghost hero-edit" aria-label="Edit layout" title="Edit layout: move, resize, hide and add widgets" onClick={beginLayoutEdit}>
              <LayoutDashboard />
            </button>
          </div>
          <ObjectiveInput key={day} day={day} value={plan.objective} />
          {isToday && <DialoguesSoon />}
          {isToday && <RenewalsSoon />}
        </div>
        <div className="hero-stats">
          <ProgressRing value={progress} size={104} stroke={10} label={`${doneCount} of ${topLevel.length} tasks done`} />
          <div className={cx("stat", cap.overcommitted && !dayOff && "warn")}>
            <div className="stat-label">
              <Gauge /> Planned focus
              {plan.capacity_mode === "manual" ? (
                <button
                  className="chip"
                  style={{ cursor: "pointer", marginLeft: "auto" }}
                  title="Capacity was set by hand — click to compute it from working hours and meetings again"
                  onClick={() => api.updateDay(day, { capacity_mode: "auto" }).then(() => invalidateTasks())}
                >
                  manual · reset
                </button>
              ) : (
                <span
                  className="chip accent"
                  style={{ marginLeft: "auto" }}
                  title={data.time ? `Working hours ${formatMinutes(data.time.work_minutes)} − meetings ${formatMinutes(data.time.meeting_minutes)} − buffer` : "Working hours − meetings − buffer"}
                >
                  auto
                </span>
              )}
            </div>
            <div className="stat-value">
              {formatMinutes(cap.planned_minutes)}
              <small>
                {" / "}
                <CapacityInput day={day} value={plan.capacity_minutes} />h
                {dayOff && <span className="chip day-off-chip" title="No working hours on this day, so there is no capacity to exceed">Day off</span>}
              </small>
            </div>
            <div className="capacity-track">
              <motion.i
                initial={false}
                animate={{ width: `${loadPct * 100}%` }}
                style={{ background: cap.overcommitted && !dayOff ? "var(--red)" : dayOff ? "var(--text-3)" : loadPct > 0.85 ? "var(--orange)" : "var(--green)" }}
              />
            </div>
          </div>
          <div className="stat">
            <div className="stat-label">
              <CircleCheckBig /> Done
            </div>
            <div className="stat-value">
              {doneCount}
              <small> tasks · {formatMinutes(cap.done_minutes)}</small>
            </div>
          </div>
        </div>
      </header>

      <AnimatePresence>
        {cap.overcommitted && !dayOff && (
          <motion.div className="alert-strip" style={{ marginBottom: 16 }} initial={{ opacity: 0, height: 0 }} animate={{ opacity: 1, height: "auto" }} exit={{ opacity: 0, height: 0 }}>
            <AlertTriangle /> You’ve planned {formatMinutes(-cap.remaining_capacity)} more than your capacity. Move something back to the backlog or tomorrow.
            {cap.unestimated_count > 0 && <span className="faint"> ({cap.unestimated_count} task(s) without an estimate counted as {formatMinutes(settings?.default_task_minutes ?? 30)} each — set their time on the card)</span>}
          </motion.div>
        )}
      </AnimatePresence>

      {isToday && <GettingStarted empty={emptyWorkspace} />}
    </>
  );
}

export function MeetingsWidget() {
  const { day, isToday, data } = useTodayCtx();
  if (!(data.meetings.length > 0 || isToday)) return null;
  return <TodayMeetings day={day} isToday={isToday} meetings={data.meetings} minutes={data.time?.meeting_minutes_total ?? 0} dayOff={data.time?.work_minutes === 0} />;
}

export function TimelineWidget() {
  const { day } = useTodayCtx();
  return <DayTimeline day={day} />;
}

export function TrayWidget() {
  const { day, isToday, data, columns, backlogTotal, overContainer, activeTask, card } = useTodayCtx();
  const ui = useUi();
  const overdueRows = useFirstThen(columns.overdue!); // years of them must not hold the page back
  const dueRows = useFirstThen(columns.due!);
  return (
          <aside className="tray">
            {data.overdue.length > 0 && (
              <div className="tray-panel" style={{ borderColor: "color-mix(in srgb, var(--red) 30%, var(--border))" }}>
                <div className="tray-head">
                  <span className="section-label" style={{ color: "var(--red-text)" }}>
                    Overdue · {data.overdue.length}
                  </span>
                  <button
                    className="btn sm ghost"
                    onClick={() => void bulkMove(data.overdue, (t) => api.moveTask(t.id, { scheduled_date: day }), (n) => {
                      const timed = data.overdue.filter((t) => t.timebox_start).length; // a start time belongs to its day
                      return `Moved ${n} overdue ${n === 1 ? "task" : "tasks"} to ${isToday ? "today" : friendlyDate(day)}${timed ? ` · ${timed} start ${timed === 1 ? "time was" : "times were"} cleared` : ""}`;
                    })}
                  >
                    Move all to {isToday ? "today" : prettyDay(day)} <ArrowRight />
                  </button>
                </div>
                <SortableContext id="overdue" items={columns.overdue!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  {overdueRows.map((t) => card(t, "overdue"))}
                </SortableContext>
              </div>
            )}
            {columns.due!.length > 0 && (
              <div className="tray-panel" aria-label="Due">
                <div className="tray-head">
                  <span className="section-label">Due · {columns.due!.length}</span>
                </div>
                <SortableContext id="due" items={columns.due!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                  {dueRows.map((t) => card(t, "due"))}
                </SortableContext>
              </div>
            )}
            <DroppablePanel id="backlog" active={overContainer === "backlog" && activeTask?.status !== "backlog"}>
              <div className="tray-head">
                <span className="section-label" style={{ display: "flex", alignItems: "center", gap: 6 }}>
                  <Inbox size={13} /> Backlog · {backlogTotal}
                </span>
                <button className="btn sm ghost" onClick={() => ui.navigate("backlog")}>
                  All <ArrowRight />
                </button>
              </div>
              <SortableContext id="backlog" items={columns.backlog!.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                {columns.backlog!.slice(0, 40).map((t) => card(t, "backlog"))}
              </SortableContext>
              {backlogTotal > 40 && columns.backlog!.length > 0 && (
                <button className="btn sm ghost tray-more" onClick={() => ui.navigate("backlog")}>
                  +{backlogTotal - Math.min(40, columns.backlog!.length)} more in the backlog <ArrowRight />
                </button>
              )}
              {columns.backlog!.length === 0 && <div className="column-empty">Backlog is clear</div>}
            </DroppablePanel>
          </aside>
  );
}

export function BoardWidget() {
  const { day, columns, overContainer, activeTask, card } = useTodayCtx();
  return (
          <div className="board">
            {COLUMNS.map((status) => {
              const tasks = columns[status]!;
              const mins = tasks.reduce((s, t) => s + (t.estimate_minutes ?? 0), 0);
              return (
                // a card slides only when its place in the column changes, not when the whole board moves (it would cross the title)
                <DroppableColumn key={status} id={status} active={overContainer === status && activeTask?.status !== status}>
                  <div className="column-head">
                    <StatusDot status={status} /> {COLUMN_LABEL[status]} <span className="count">{tasks.length}</span>
                    {mins > 0 && <span className="mins">{formatMinutes(mins)}</span>}
                  </div>
                  <SortableContext id={status} items={tasks.map((t) => t.id)} strategy={verticalListSortingStrategy}>
                    <AnimatePresence initial={false}>
                      {tasks.map((t, i) => (
                        <motion.div key={t.id} layout="position" layoutDependency={`${status}:${i}`} initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, scale: 0.96 }} transition={{ duration: 0.18 }}>
                          {card(t, status)}
                        </motion.div>
                      ))}
                    </AnimatePresence>
                  </SortableContext>
                  {tasks.length === 0 && <div className="column-empty">{COLUMN_EMPTY[status]}</div>}
                  {status === "planned" && <AddRow placeholder="Add task (~50m)" defaults={{ scheduled_date: day }} />}
                </DroppableColumn>
              );
            })}
          </div>
  );
}

export function ActionsWidget() {
  const { day, data, topLevel, showReview, setShowReview, rolling, setRolling, nextDay, nextLabel, todayIso } = useTodayCtx();
  const ui = useUi();
  const plan = data.plan;
  return (
    <>
      <div className="day-actions">
        <button
          className="btn"
          onClick={async () => {
            const j = await api.journal(day);
            ui.navigate("notes", j.id);
          }}
        >
          <BookOpen /> {data.journal ? "Open journal" : "Start today’s journal"}
        </button>
        <button className={cx("btn", showReview && "primary")} onClick={() => setShowReview((s) => !s)}>
          <MoonStar /> {plan.review.completed_at ? "Review complete" : "End-of-day review"}
        </button>
        <button
          className="btn ghost"
          title={`Move unfinished tasks to the next working day (${prettyDay(nextDay)}); their start times are dropped`}
          disabled={rolling}
          aria-busy={rolling}
          onClick={async () => {
            if (rolling) return;
            setRolling(true);
            try {
              const r = await api.rollOver(day);
              invalidateTasks();
              const changed = r.moved + r.held;
              if (changed === 0) {
                toast.success(r.past_due ? `Nothing moved: ${plural(r.past_due, "task is", "tasks are")} due ${day === todayIso ? "today" : "that day"} or overdue` : "Nothing to roll over");
                return;
              }
              const note = r.past_due
                ? `${plural(r.past_due, "task", "tasks")} would pass ${r.past_due === 1 ? "its" : "their"} deadline: ${[r.held ? `${r.held} moved to ${r.held === 1 ? "its" : "their"} due day` : "", r.past_due - r.held ? `${r.past_due - r.held} left where ${r.past_due - r.held === 1 ? "it is" : "they are"}` : ""].filter(Boolean).join(", ")}.`
                : undefined;
              const where = r.moved ? friendlyDate(r.target) : "its due day";
              (r.past_due ? toast.warning : toast.success)(`Moved ${plural(changed, "task", "tasks")} to ${r.moved ? where : "their due days"}`, {
                ...(note ? { description: note } : {}),
                action: { label: "Undo", onClick: () => undoRollOver(r.undo) },
              });
            } catch (e) {
              toast.error(errorText(e));
            } finally {
              setRolling(false);
            }
          }}
        >
          <CalendarCheck2 /> Roll unfinished to {nextLabel}
        </button>
      </div>

      <AnimatePresence>
        {showReview && (
          <motion.div initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: 8 }}>
            <ReviewCard key={day} day={day} review={plan.review} tasks={topLevel} />
          </motion.div>
        )}
      </AnimatePresence>

    </>
  );
}
