import { useDraggable, useDroppable } from "@dnd-kit/core";
import { AlarmClock, ChevronRight, Flag, GripVertical, Plus } from "lucide-react";
import { memo, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { canNest, childLabel, derivedStatus, DERIVED_LABEL, doneOfTotal, type DropZone, type FlatRow, KINDS, KIND_META, progressText } from "../lib/roadmap";
import type { ColId } from "../lib/roadmapPrefs";
import type { Project, Task, TaskKind } from "../lib/types";
import { cx, formatMinutes, friendlyDate, isoDay } from "../lib/util";
import { KindBadge } from "./RoadmapParts";
import { StateGlyph } from "./WeekCard";

export interface DropHint {
  id: string;
  zone: DropZone;
  ok: boolean;
}

export interface RowProps {
  row: FlatRow;
  cols: ColId[];
  project?: Project;
  parentKind: TaskKind | null;
  tabbable: boolean;
  renaming: boolean;
  hint: DropHint | null;
  dragging: boolean;
  onFocusRow: (id: string) => void;
  onToggle: (id: string) => void;
  onOpen: (id: string) => void;
  onAdd: (id: string) => void;
  onStartRename: (id: string) => void;
  onRename: (id: string, title: string | null) => void;
  onToggleDone: (t: Task) => void;
  onKind: (t: Task, kind: TaskKind) => void;
  onKeyDown: (e: KeyboardEvent<HTMLDivElement>, row: FlatRow) => void;
}

/** "Dec 1 – Dec 19" (or one day), with the year only when it is not this one. */
export function spanText(a: string | null, b: string | null, today = isoDay()): string {
  const f = (d: string) => friendlyDate(d, today).replace(/^\w+ /, "");
  if (a && b && a !== b) return `${f(a)} – ${f(b)}`;
  const one = a ?? b;
  return one ? f(one) : "";
}

function RowImpl(p: RowProps) {
  const { row, cols, project, tabbable, renaming, hint, dragging } = p;
  const t = row.node.task;
  const r = row.node.rollup;
  const container = row.hasChildren;
  const dnd = useDraggable({ id: t.id, data: { task: t } });
  const drop = useDroppable({ id: t.id });
  const setRef = (el: HTMLDivElement | null) => {
    dnd.setNodeRef(el);
    drop.setNodeRef(el);
  };
  const state = derivedStatus(t, container ? r : undefined);
  const glyph = state === "done" ? "done" : state === "in_progress" ? "in_progress" : state === "blocked" ? "blocked" : "planned";
  const today = isoDay();
  const overdueLeaf = !container && t.status !== "done" && !!(t.due_date ?? t.scheduled_date) && (t.due_date ?? t.scheduled_date)! < today;
  const overdue = container ? (r?.overdue ?? 0) : overdueLeaf ? 1 : 0;
  const [draft, setDraft] = useState(t.title);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (renaming) {
      setDraft(t.title);
      requestAnimationFrame(() => (input.current?.focus(), input.current?.select()));
    }
  }, [renaming, t.title]);
  const finish = (save: boolean) => p.onRename(t.id, save && draft.trim() && draft.trim() !== t.title ? draft.trim() : null);
  const addLabel = childLabel(t.kind);
  const mine = hint && hint.id === t.id ? hint : null;
  const dates = container ? spanText(r?.earliest ?? null, r?.latest ?? null, today) : spanText(t.scheduled_date, null, today);
  const due = !container && t.due_date ? `due ${spanText(t.due_date, null, today)}` : "";
  const minutes = container ? (r?.estimate_minutes ?? 0) : (t.estimate_minutes ?? 0);

  const cell: Record<ColId, JSX.Element> = {
    status: (
      <div role="gridcell" className="rm-cell rm-status" key="status">
        {container ? (
          <span className={cx("rm-state", `st-${glyph}`)} title={DERIVED_LABEL[state]}>
            <StateGlyph state={glyph} size={15} />
            <span>{DERIVED_LABEL[state]}</span>
          </span>
        ) : (
          <button
            type="button"
            className={cx("rm-state", "rm-toggle", `st-${glyph}`)}
            aria-label={t.status === "done" ? `Reopen ${t.title}` : `Mark ${t.title} done`}
            title={t.status === "done" ? "Done: click to reopen" : "Click to mark done"}
            onClick={(e) => (e.stopPropagation(), p.onToggleDone(t))}
            onPointerDown={(e) => e.stopPropagation()}
          >
            <StateGlyph state={glyph} size={15} />
            <span>{DERIVED_LABEL[state]}</span>
          </button>
        )}
      </div>
    ),
    progress: (
      <div role="gridcell" className="rm-cell rm-progress" key="progress">
        {container && r && r.total > 0 ? (
          <>
            <div className="rm-bar" role="img" aria-label={progressText(r)} title={progressText(r)}>
              <i className="done" style={{ width: `${(100 * r.done) / r.total}%` }} />
              <i className="prog" style={{ width: `${(100 * r.in_progress) / r.total}%` }} />
              <i className="blk" style={{ width: `${(100 * r.blocked) / r.total}%` }} />
            </div>
            <span className="rm-pct tnum">{r.percent ?? 0}%</span>
          </>
        ) : null}
      </div>
    ),
    count: (
      <div role="gridcell" className="rm-cell rm-count tnum" key="count" title={r && container ? `${r.open} not started, ${r.in_progress} in progress, ${r.blocked} blocked, ${r.done} done` : undefined}>
        {container ? doneOfTotal(r) : ""}
      </div>
    ),
    estimate: (
      <div role="gridcell" className="rm-cell rm-est tnum" key="estimate" title={container && r ? `${formatMinutes(r.done_minutes)} of ${formatMinutes(r.estimate_minutes)} done` : undefined}>
        {minutes > 0 ? formatMinutes(minutes) : ""}
      </div>
    ),
    dates: (
      <div role="gridcell" className="rm-cell rm-dates" key="dates">
        <span className="tnum">{dates || due}</span>
        {dates && due && <span className="faint tnum"> · {due}</span>}
        {overdue > 0 && (
          <span className="rm-late" title={`${overdue} overdue`}>
            <AlarmClock aria-hidden /> {container ? `${overdue} overdue` : "overdue"}
          </span>
        )}
      </div>
    ),
    project: (
      <div role="gridcell" className="rm-cell rm-project" key="project">
        {project && (
          <span className="project-pill" title={project.name}>
            {project.emoji ? <span aria-hidden>{project.emoji}</span> : <span className="dot" style={{ background: project.color ?? "var(--text-3)" }} />}
            <span className="rm-ellipsis">{project.name}</span>
          </span>
        )}
      </div>
    ),
    priority: (
      <div role="gridcell" className="rm-cell rm-prio" key="priority">
        {t.priority < 4 && (
          <span className={`prio-flag p${t.priority}`} title={`Priority ${t.priority}`}>
            <Flag fill="currentColor" aria-hidden /> P{t.priority}
          </span>
        )}
      </div>
    ),
  };

  return (
    <div
      ref={setRef}
      role="row"
      aria-level={row.depth + 1}
      aria-expanded={row.hasChildren ? row.expanded : undefined}
      aria-label={`${KIND_META[t.kind].label}: ${t.title}`}
      tabIndex={tabbable ? 0 : -1}
      data-row-id={t.id}
      data-kind={t.kind}
      data-depth={row.depth}
      className={cx("rm-row", `k-${t.kind}`, dragging && "dragging", t.status === "done" && !container && "done", mine && `drop-${mine.zone}`, mine && !mine.ok && "drop-bad")}
      onFocus={(e) => e.target === e.currentTarget && p.onFocusRow(t.id)}
      onClick={() => p.onOpen(t.id)}
      onKeyDown={(e) => p.onKeyDown(e, row)}
    >
      <div role="gridcell" className="rm-cell rm-title" style={{ paddingLeft: `calc(${row.depth} * var(--rm-indent) + 0.35rem)` }}>
        <span className="rm-grip" aria-hidden title="Drag to move" {...dnd.listeners} {...dnd.attributes} tabIndex={-1}>
          <GripVertical />
        </span>
        {row.hasChildren ? (
          <button type="button" className={cx("rm-twisty", row.expanded && "open")} aria-label={`${row.expanded ? "Collapse" : "Expand"} ${t.title}`} onClick={(e) => (e.stopPropagation(), p.onToggle(t.id))} onPointerDown={(e) => e.stopPropagation()} tabIndex={-1}>
            <ChevronRight aria-hidden />
          </button>
        ) : (
          <span className="rm-twisty none" aria-hidden />
        )}
        <label className="rm-kind" onClick={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()} title="Change the level">
          <KindBadge kind={t.kind} />
          <select aria-label={`Level of ${t.title}`} value={t.kind} onChange={(e) => p.onKind(t, e.target.value as TaskKind)} tabIndex={-1}>
            {KINDS.map((k) => (
              <option key={k} value={k} disabled={!canNest(k, p.parentKind)}>
                {KIND_META[k].label}
              </option>
            ))}
          </select>
        </label>
        {renaming ? (
          <input
            ref={input}
            className="rm-rename"
            aria-label={`Rename ${t.title}`}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            onClick={(e) => e.stopPropagation()}
            onPointerDown={(e) => e.stopPropagation()}
            onKeyDown={(e) => {
              e.stopPropagation();
              if (e.key === "Enter") (e.preventDefault(), finish(true));
              if (e.key === "Escape") (e.preventDefault(), finish(false));
            }}
            onBlur={() => finish(true)}
          />
        ) : (
          <span className="rm-name" title={t.title} onDoubleClick={(e) => (e.stopPropagation(), p.onStartRename(t.id))}>
            {t.title}
          </span>
        )}
        {!renaming && (
          <button type="button" className="rm-add" aria-label={`Add ${addLabel.toLowerCase()} under ${t.title}`} title={`Add ${addLabel.toLowerCase()}`} onClick={(e) => (e.stopPropagation(), p.onAdd(t.id))} onPointerDown={(e) => e.stopPropagation()} tabIndex={-1}>
            <Plus aria-hidden /> {addLabel}
          </button>
        )}
      </div>
      {cols.map((c) => cell[c])}
    </div>
  );
}

export const RoadmapRow = memo(RowImpl);
