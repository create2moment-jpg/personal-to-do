import { useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarRange, Check, Clock, Wand2, X } from "lucide-react";
import { useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { lanes } from "../lib/lanes";
import { invalidateTasks } from "../lib/queries";
import type { Task, TimeboxProposal, TimeSpan } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx, formatMinutes, isoDay, workspaceMinutes } from "../lib/util";
import { errorText } from "../lib/errors";

const SNAP = 15;
const toMin = (hhmm: string) => {
  const [h, m] = hhmm.split(":").map(Number);
  return h! * 60 + m!;
};
const toHhmm = (m: number) => `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`;

/**
 * Timeboxing: the working day as a strip — meetings, timeboxed tasks and the free
 * time between. Drag a task onto the strip (or pick a free slot) to give it a start
 * time; "Fill my free time" proposes a plan you can apply or dismiss.
 */
export function DayTimeline({ day }: { day: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data: tl } = useQuery({ queryKey: ["timeline", day], queryFn: () => api.timeline(day) });
  const [chosen, setOpen] = useState<boolean | null>(null);
  const [proposal, setProposal] = useState<TimeboxProposal | null>(null);
  const [slotMenu, setSlotMenu] = useState<TimeSpan | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  const strip = useRef<HTMLDivElement>(null);

  const range = useMemo(() => {
    if (!tl) return { start: 480, end: 1020 };
    const spans = [...tl.meetings, ...tl.boxes, ...(proposal?.placements ?? [])];
    let start = tl.window ? toMin(tl.window.start) : 480;
    let end = tl.window ? toMin(tl.window.end) : 1020;
    for (const s of spans) {
      start = Math.min(start, toMin(s.start));
      end = Math.max(end, toMin(s.end));
    }
    return { start: Math.floor(start / 60) * 60, end: Math.min(24 * 60, Math.ceil(end / 60) * 60) };
  }, [tl, proposal]);

  if (!tl) return null;
  // a day off with nothing on the strip is one line, until it is opened
  const quiet = !tl.window && tl.meetings.length === 0 && tl.boxes.length === 0 && !proposal;
  const open = chosen ?? !quiet;
  const span = range.end - range.start || 60;
  const pos = (s: { start: string; end: string }) => ({
    left: `${((toMin(s.start) - range.start) / span) * 100}%`,
    width: `${Math.max(0.6, ((toMin(s.end) - toMin(s.start)) / span) * 100)}%`,
  });
  // what happens at the same time lies side by side, never on top of each other
  const blocks = [...tl.meetings, ...tl.boxes, ...(proposal?.placements ?? [])];
  const placed = lanes(blocks.map((b) => ({ from: toMin(b.start), to: toMin(b.end) })));
  const most = Math.max(1, ...placed.map((l) => l.of));
  const block = (b: { start: string; end: string }) => {
    const { lane, of } = placed[blocks.indexOf(b as (typeof blocks)[number])]!;
    if (of === 1) return pos(b);
    const at = (n: number) => `calc(4px + (100% - 8px) * ${n / of} + 1px)`;
    return { ...pos(b), top: at(lane), bottom: at(of - 1 - lane) };
  };
  const hours: number[] = [];
  for (let h = range.start; h <= range.end; h += 60) hours.push(h);
  const now = new Date();
  const nowMin = day === isoDay(now) ? workspaceMinutes(now) : null; // workspace time, like everything else on the page

  const refresh = () => {
    invalidateTasks(qc);
    void qc.invalidateQueries({ queryKey: ["timeline", day] });
  };
  const place = async (taskId: string, start: string | null) => {
    setOpen(true); // working on it: it must not fold under your hands
    try {
      await api.timebox(taskId, day, start);
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const minuteAt = (clientX: number) => {
    const r = strip.current!.getBoundingClientRect();
    const m = range.start + ((clientX - r.left) / r.width) * span;
    return Math.max(range.start, Math.min(range.end - SNAP, Math.round(m / SNAP) * SNAP));
  };
  const propose = async () => {
    try {
      const p = await api.proposeTimeboxes(day);
      if (p.placements.length === 0) toast.info(tl.unboxed.length ? "None of the remaining tasks fits into the free time left today" : "Every task on this day already has a time");
      else setProposal(p);
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const apply = async () => {
    if (!proposal) return;
    try {
      await api.applyTimeboxes(day, proposal.placements.map((p) => ({ task_id: p.task.id, start: p.start })));
      toast.success(`${proposal.placements.length} task(s) timeboxed`);
      setProposal(null);
      refresh();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <section className={cx("card timeline-card today-card", !open && "folded")} aria-label="Day timeline">
      <div className="tray-head">
        <button className="btn sm ghost" style={{ paddingLeft: 2 }} onClick={() => setOpen(!open)} aria-expanded={open}>
          <CalendarRange /> <strong>Timeline</strong>
          <span className="faint">
            {tl.window ? `${tl.window.start}–${tl.window.end} · ${formatMinutes(tl.free_minutes)} free` : "not a working day"}
            {tl.boxes.length > 0 && ` · ${tl.boxes.length} timeboxed`}
          </span>
        </button>
        {(open || quiet) && !proposal && (
          <button className="btn sm" disabled={tl.unboxed.length === 0 || tl.free.length === 0} onClick={() => void propose()} title="Proposes start times for this day's open tasks — most important first. Nothing changes until you apply.">
            <Wand2 /> Fill my free time
          </button>
        )}
        {proposal && (
          <div style={{ display: "flex", gap: 4 }}>
            <button className="btn sm ghost" onClick={() => setProposal(null)}>
              Dismiss
            </button>
            <button className="btn sm primary" onClick={() => void apply()}>
              <Check /> Apply {proposal.placements.length}
            </button>
          </div>
        )}
      </div>
      {open && (
        <>
          <div
            ref={strip}
            className={cx("tl-strip", dropAt !== null && "drop-active")}
            style={most > 2 ? { height: 10 + most * 24 } : undefined}
            onDragOver={(e) => {
              if (!e.dataTransfer.types.includes("application/x-ppos-task")) return;
              e.preventDefault();
              setDropAt(minuteAt(e.clientX));
            }}
            onDragLeave={() => setDropAt(null)}
            onDrop={(e) => {
              const id = e.dataTransfer.getData("application/x-ppos-task");
              const at = minuteAt(e.clientX);
              setDropAt(null);
              if (id) void place(id, toHhmm(at));
            }}
          >
            {hours.map((h) => (
              <span key={h} className="tl-hour" style={{ left: `${((h - range.start) / span) * 100}%` }}>
                {toHhmm(h).replace(/:00$/, "")}
              </span>
            ))}
            {tl.window && <div className="tl-work" style={pos(tl.window)} aria-hidden />}
            {tl.free.map((f) => (
              <button key={f.start} className="tl-free" style={pos(f)} title={`Free ${f.start}–${f.end} (${formatMinutes(f.minutes)}) — place a task here`} aria-label={`Free ${f.start} to ${f.end}`} onClick={() => setSlotMenu(slotMenu?.start === f.start ? null : f)} />
            ))}
            {tl.meetings.map((m) => (
              <div key={m.id} className={cx("tl-block meeting", !m.attending && "skipped")} style={block(m)} title={`${m.start}–${m.end} ${m.title}${m.attending ? "" : " (not attending)"}`}>
                <span>{m.title}</span>
              </div>
            ))}
            {tl.boxes.map((b) => (
              <div
                key={b.task.id}
                className={cx("tl-block task", b.task.status === "done" && "done")}
                style={block(b)}
                draggable
                onDragStart={(e) => e.dataTransfer.setData("application/x-ppos-task", b.task.id)}
                title={`${b.start}–${b.end} ${b.task.title}`}
              >
                <button className="tl-open" onClick={() => ui.openTask(b.task.id)}>
                  {b.task.title}
                </button>
                <button className="tl-x" aria-label={`Remove the time from ${b.task.title}`} onClick={() => void place(b.task.id, null)}>
                  <X size={11} />
                </button>
              </div>
            ))}
            {proposal?.placements.map((p) => (
              <div key={p.task.id} className="tl-block proposed" style={block(p)} title={`Proposed ${p.start}–${p.end} ${p.task.title}`}>
                <span>{p.task.title}</span>
              </div>
            ))}
            {dropAt !== null && <div className="tl-drop" style={{ left: `${((dropAt - range.start) / span) * 100}%` }}>{toHhmm(dropAt)}</div>}
            {nowMin !== null && nowMin >= range.start && nowMin <= range.end && <div className="tl-now" style={{ left: `${((nowMin - range.start) / span) * 100}%` }} aria-hidden />}
          </div>

          {slotMenu && (
            <div className="tl-menu" role="menu" aria-label={`Place a task at ${slotMenu.start}`}>
              <span className="faint">
                <Clock size={12} /> {slotMenu.start}–{slotMenu.end}:
              </span>
              {tl.unboxed.length === 0 && <span className="faint">no open task without a time on this day</span>}
              {tl.unboxed.map((t) => (
                <button
                  key={t.id}
                  role="menuitem"
                  className="filter-chip"
                  onClick={() => {
                    setSlotMenu(null);
                    void place(t.id, slotMenu.start);
                  }}
                >
                  {t.title} · {formatMinutes(t.estimate_minutes ?? tl.default_minutes)}
                </button>
              ))}
            </div>
          )}

          {proposal && proposal.unplaced.length > 0 && <div className="faint tl-note">Doesn’t fit today: {proposal.unplaced.map((t) => t.title).join(", ")}</div>}

          {tl.unboxed.length > 0 && !slotMenu && (
            <div className="tl-unboxed" aria-label="Tasks without a time">
              <span className="faint">Drag onto the timeline:</span>
              {tl.unboxed.map((t) => (
                <UnboxedChip key={t.id} t={t} minutes={t.estimate_minutes ?? tl.default_minutes} />
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}

function UnboxedChip({ t, minutes }: { t: Task; minutes: number }) {
  return (
    <span className="tl-chip" draggable onDragStart={(e) => e.dataTransfer.setData("application/x-ppos-task", t.id)} title="Drag onto the timeline to give it a start time">
      {t.title} <span className="faint">{formatMinutes(minutes)}</span>
    </span>
  );
}
