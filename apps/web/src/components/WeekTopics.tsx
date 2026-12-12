import { SortableContext, type SortingStrategy } from "@dnd-kit/sortable";
import { useQuery } from "@tanstack/react-query";
import { ArrowRight, ChevronsRight, Rocket, Search } from "lucide-react";
import type { RefObject } from "react";
import { api } from "../lib/api";
import { useTask } from "../lib/queries";
import type { Project, Task, TaskStatus, Week } from "../lib/types";
import { addDays, cx, friendlyDate, isoDay } from "../lib/util";
import { groupDoneByDay } from "../lib/weekModel";
import { type Density, type Segment } from "../lib/weekPrefs";
import { useUi } from "../lib/ui-store";
import { SortableTaskCard, TaskCard } from "./TaskCard";
import { DayColumn } from "./WeekColumn";

const SEGMENT_LABEL: Record<Segment, string> = { new: "New", sprint: "Sprint", in_progress: "In progress", blocked: "Blocked", done: "Done" };

export interface TopicsData {
  backlog: Task[];
  backlogTotal: number;
  inProgress: Task[];
  blocked: Task[];
  done: Task[];
}

export interface TopicsProps {
  week: Week;
  data: TopicsData;
  q: string;
  setQ: (q: string) => void;
  segment: Segment;
  /** The segments that are shown (the "Show" menu can hide some). */
  segments: Segment[];
  setSegment: (s: Segment) => void;
  /** 3000 px and wider: the segments are columns side by side instead of tabs. */
  columns: boolean;
  collapsed: boolean;
  setCollapsed: (c: boolean) => void;
  trayOpen: boolean;
  setTrayOpen: (f: (o: boolean) => boolean) => void;
  gridRef: RefObject<HTMLDivElement | null>;
  laneRef: RefObject<HTMLElement | null>;
  sideRef: RefObject<HTMLDivElement>;
  over: string | null;
  dragging: boolean;
  strategy: SortingStrategy;
  planDays: string[];
  onPlan: (t: Task, day: string) => void;
  onToggleDone: (t: Task) => void;
  onSetStatus: (t: Task, s: TaskStatus) => void;
  projectOf: (t: Task) => Project | undefined;
  density: Density;
  fullMeta: boolean;
}

/** "Waiting on …": what a blocked task waits for (its unfinished dependencies). */
function BlockedBy({ id }: { id: string }) {
  const { data: ids = [] } = useQuery({ queryKey: ["task-deps", id], queryFn: () => api.dependencies(id), staleTime: 30_000 });
  if (ids.length === 0) return null;
  return (
    <div className="wk-foot" title="Tasks this one waits on">
      Waiting on {ids.slice(0, 2).map((d, i) => <DepTitle key={d} id={d} first={i === 0} />)}
      {ids.length > 2 && ` +${ids.length - 2}`}
    </div>
  );
}
function DepTitle({ id, first }: { id: string; first: boolean }) {
  const { data } = useTask(id);
  return (
    <>
      {first ? "" : ", "}
      <b>{data?.title ?? "…"}</b>
    </>
  );
}

export function TopicsPanel(p: TopicsProps) {
  const ui = useUi();
  const { week, data } = p;
  const hasSprint = !!week.sprint;
  const counts: Record<Segment, number> = { new: data.backlogTotal, sprint: week.sprint_backlog.length, in_progress: data.inProgress.length, blocked: data.blocked.length, done: data.done.length };
  const weekDays = week.days.map((d) => d.day);
  const monday = week.week_start;
  const newThisWeek = (t: Task) => {
    const d = isoDay(new Date(t.created_at));
    return d >= monday && d <= weekDays[6]!;
  };
  const card = { look: "week" as const, density: p.density, fullMeta: p.fullMeta, onOpen: ui.openTask, onSetStatus: p.onSetStatus };

  const segments = (
    <div className="topics-seg" role="group" aria-label="Topics">
      {p.segments.map((s) => (
        <button key={s} type="button" aria-pressed={p.segment === s} className={cx("seg", `k-${s}`)} onClick={() => p.setSegment(s)}>
          <span>{SEGMENT_LABEL[s]}</span>
          <span className="count">{counts[s]}</span>
        </button>
      ))}
    </div>
  );
  const bar = (
    <span className="topics-tools">
      <button
        type="button"
        className="btn sm ghost tray-toggle"
        aria-expanded={p.trayOpen}
        aria-controls="week-tray"
        onClick={() => {
          p.setTrayOpen((o) => !o);
          // opening: keep the day headers in view above the bar
          if (!p.trayOpen) requestAnimationFrame(() => p.gridRef.current?.querySelector(".wd-head")?.scrollIntoView({ block: "nearest" }));
        }}
      >
        {p.trayOpen ? "Hide" : "Show"}
      </button>
      <button type="button" className="btn sm ghost topics-collapse" aria-label="Collapse the Topics panel" title="Collapse the Topics panel" onClick={() => p.setCollapsed(true)}>
        <ChevronsRight />
      </button>
    </span>
  );

  const head = (kind: Segment) => (
    <div className="tray-head topics-head">
      {p.columns ? (
        <span className="section-label topics-title">
          {SEGMENT_LABEL[kind]} · {counts[kind]}
        </span>
      ) : (
        <>
          {segments}
          {bar}
        </>
      )}
    </div>
  );

  const lane = (kind: Segment) => {
    const common = { className: cx("lane", `topic-${kind}`) };
    const empty = (text: string) => <div className="column-empty">{text}</div>;
    if (kind === "new")
      return (
        <DayColumn key={kind} id="backlog" className={cx(common.className, "backlog-lane", p.over === "backlog" && p.dragging && "drop-active")}>
          {head(kind)}
          <div className="topics-find">
            <label className="search-input">
              <Search />
              <input className="input" value={p.q} placeholder="Search new topics" aria-label="Search new topics" onChange={(e) => p.setQ(e.target.value)} />
            </label>
            <button type="button" className="btn sm ghost" onClick={() => ui.navigate("backlog")}>
              All <ArrowRight />
            </button>
          </div>
          <div className="faint tray-hint topics-hint">Newest first. Drag a topic onto a day to plan it. No sprint needed.</div>
          <SortableContext id="backlog" items={data.backlog.map((t) => t.id)} strategy={p.strategy}>
            <div className="tray-cards" id="week-tray">
              {data.backlog.slice(0, 40).map((t) => (
                <SortableTaskCard key={t.id} containerId="backlog" task={t} project={p.projectOf(t)} onPlan={p.onPlan} planDays={p.planDays} newDot={newThisWeek(t)} {...card} />
              ))}
            </div>
          </SortableContext>
          {data.backlog.length === 0 && empty(p.q ? "No match" : "Backlog is clear")}
        </DayColumn>
      );
    if (kind === "sprint") {
      if (!hasSprint)
        return (
          <DayColumn key={kind} id="sprint-backlog" disabled innerRef={p.laneRef} className={cx(common.className, "disabled", "slim")}>
            {head(kind)}
            <div className="slim-lane">
              <Rocket size={13} />
              <span>
                <strong>No sprint this week</strong> <span className="faint">· drops are off</span>
              </span>
              <button className="btn sm" onClick={() => ui.navigate("sprint")}>
                Start a sprint
              </button>
            </div>
          </DayColumn>
        );
      return (
        <DayColumn key={kind} id="sprint-backlog" innerRef={p.laneRef} className={cx(common.className, p.over === "sprint-backlog" && p.dragging && "drop-active")}>
          {head(kind)}
          <div className="topics-find">
            <span className="faint topics-hint">Unscheduled sprint work: drag onto a day.</span>
            <button type="button" className="btn sm ghost" onClick={() => ui.navigate("sprint")}>
              Sprint <ArrowRight />
            </button>
          </div>
          <SortableContext id="sprint-backlog" items={week.sprint_backlog.map((t) => t.id)} strategy={p.strategy}>
            <div className="tray-cards">
              {week.sprint_backlog.map((t) => (
                <SortableTaskCard key={t.id} containerId="sprint-backlog" task={t} project={p.projectOf(t)} onToggleDone={p.onToggleDone} {...card} />
              ))}
            </div>
          </SortableContext>
          {week.sprint_backlog.length === 0 && empty("Everything in the sprint is scheduled")}
        </DayColumn>
      );
    }
    const plain = (t: Task, foot?: React.ReactNode) => <TaskCard key={t.id} task={t} project={p.projectOf(t)} onToggleDone={p.onToggleDone} foot={foot} {...card} />;
    let body: React.ReactNode;
    if (kind === "in_progress")
      body = data.inProgress.length ? data.inProgress.map((t) => plain(t, <div className="wk-foot">{t.scheduled_date ? friendlyDate(t.scheduled_date) : "Not planned for a day"}</div>)) : empty("Nothing in progress");
    else if (kind === "blocked") body = data.blocked.length ? data.blocked.map((t) => plain(t, <BlockedBy id={t.id} />)) : empty("Nothing is blocked");
    else {
      const groups = groupDoneByDay(data.done, (iso) => isoDay(new Date(iso)), monday, addDays(monday, 7));
      body = groups.length
        ? groups.map((g) => (
            <div key={g.day} className="topics-day">
              <div className="topics-day-head">
                {friendlyDate(g.day)} · {g.tasks.length}
              </div>
              {g.tasks.map((t) => plain(t))}
            </div>
          ))
        : empty("Nothing finished yet this week");
    }
    return (
      <section key={kind} className={cx("week-day", common.className)} aria-label={SEGMENT_LABEL[kind]}>
        {head(kind)}
        <div className="tray-cards topics-list" id={p.columns ? undefined : "week-tray"}>
          {body}
        </div>
      </section>
    );
  };

  if (p.collapsed)
    return (
      <div ref={p.sideRef} className="week-side topics collapsed">
        <button type="button" className="topics-rail" aria-label={`Show the Topics panel (${counts.new} new)`} onClick={() => p.setCollapsed(false)}>
          <span className="topics-rail-label">Topics</span>
          <span className="count">{counts.new}</span>
        </button>
      </div>
    );
  return (
    <div ref={p.sideRef} className={cx("week-side topics", p.trayOpen && "tray-open", p.columns && "as-columns")}>
      {p.columns ? p.segments.map(lane) : lane(p.segment)}
    </div>
  );
}
