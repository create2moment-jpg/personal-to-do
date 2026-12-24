import { TimeField } from "./TimeField";
import { useQueryClient } from "@tanstack/react-query";
import { CalendarPlus, Check, Clock, MapPin, Repeat, UserRound } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTime, usePeople, useTopics } from "../lib/queries";
import type { MeetingSeries, RecurrenceRule } from "../lib/types";
import type { ScheduleOptions } from "../lib/ui-store";
import { cx, formatMinutes, isoDay, parseDuration } from "../lib/util";
import { Dialog } from "./primitives";
import { ProjectField } from "./ProjectOptions";

type Repeat = "never" | "daily" | "weekdays" | "weekly" | "monthly";
type Ends = "never" | "on" | "after";
const DAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const QUICK = [15, 25, 30, 45, 60, 90];

/** One-click repeat choices for a new meeting: what each sets in the form below. */
const QUICK_REPEATS: { id: string; repeat: Repeat; interval: number; label: (weekday: string) => string; match: (r: Repeat, n: number, wd: number[], day: number) => boolean }[] = [
  { id: "once", repeat: "never", interval: 1, label: () => "Only this day", match: (r) => r === "never" },
  { id: "daily", repeat: "daily", interval: 1, label: () => "Every day", match: (r, n) => r === "daily" && n === 1 },
  { id: "weekdays", repeat: "weekdays", interval: 1, label: () => "Every weekday", match: (r) => r === "weekdays" },
  { id: "weekly", repeat: "weekly", interval: 1, label: (d) => `Every week on ${d}`, match: (r, n, wd, day) => r === "weekly" && n === 1 && wd.length === 1 && wd[0] === day },
  { id: "biweekly", repeat: "weekly", interval: 2, label: () => "Every 2 weeks", match: (r, n) => r === "weekly" && n === 2 },
  { id: "monthly", repeat: "monthly", interval: 1, label: () => "Every month", match: (r, n) => r === "monthly" && n === 1 },
];

/** Add a meeting yourself — once or recurring — or edit a series you created. */
export function ScheduleMeetingDialog({ open, options, onClose }: { open: boolean; options: ScheduleOptions; onClose: () => void }) {
  const series = options.series ?? null;
  return (
    <Dialog open={open} onClose={onClose} label={series ? "Edit recurring meeting" : "New meeting"} width={600}>
      {open && <Body series={series} initialDay={options.day} initialTime={options.time} recurring={!!options.recurring} onClose={onClose} />}
    </Dialog>
  );
}

/** Monday = 0 ... Sunday = 6 for a YYYY-MM-DD day. */
const weekdayOf = (iso: string) => (new Date(`${iso}T12:00:00Z`).getUTCDay() + 6) % 7;

function repeatOf(r: RecurrenceRule | undefined): Repeat {
  if (!r) return "never";
  if (r.freq === "weekly" && r.interval === 1 && r.weekdays.join() === "0,1,2,3,4") return "weekdays";
  return r.freq;
}

function Body({ series, initialDay, initialTime, recurring, onClose }: { series: MeetingSeries | null; initialDay?: string; initialTime?: string; recurring: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: people = [] } = usePeople();
  const { data: topics = [] } = useTopics();
  const plan = series?.plan ?? null;
  const today = isoDay();
  const [title, setTitle] = useState(series?.title ?? "");
  const [kind, setKind] = useState<"meeting" | "call">(plan?.kind ?? "meeting");
  const [day, setDay] = useState(initialDay ?? today);
  const [time, setTime] = useState(plan?.start_time ?? initialTime ?? "10:00");
  const [duration, setDuration] = useState(plan ? formatMinutes(plan.minutes) : "30m");
  const [who, setWho] = useState((plan?.people ?? []).join(", "));
  const [topic, setTopic] = useState(plan?.topic ?? "");
  const [project, setProject] = useState(series?.project_id ?? "");
  const [location, setLocation] = useState(plan?.location ?? "");
  const [note, setNote] = useState("");
  const [repeat, setRepeat] = useState<Repeat>(series ? repeatOf(plan?.recurrence) : recurring ? "weekly" : "never");
  const [interval, setInterval] = useState(plan?.recurrence.interval ?? 1);
  const [weekdays, setWeekdays] = useState<number[]>(plan?.recurrence.weekdays.length ? plan.recurrence.weekdays : [weekdayOf(initialDay ?? isoDay())]);
  const [ends, setEnds] = useState<Ends>(plan?.recurrence.until ? "on" : plan?.recurrence.count ? "after" : "never");
  const [until, setUntil] = useState(plan?.recurrence.until ?? "");
  const [count, setCount] = useState(plan?.recurrence.count ?? 10);
  const [saving, setSaving] = useState(false);
  const minutes = parseDuration(duration);

  const recurrence = (): RecurrenceRule | null => {
    if (repeat === "never") return null;
    const freq = repeat === "weekdays" ? "weekly" : repeat;
    return {
      freq,
      interval: repeat === "weekdays" ? 1 : Math.max(1, interval),
      weekdays: repeat === "weekdays" ? [0, 1, 2, 3, 4] : repeat === "weekly" ? weekdays : [],
      until: ends === "on" && until ? until : null,
      count: ends === "after" ? Math.max(1, count) : null,
    };
  };
  const summary = (() => {
    const r = recurrence();
    if (!r) return `Once · ${day === today ? "today" : day}`;
    const unit = { daily: "day", weekly: "week", monthly: "month" }[r.freq];
    let s = repeat === "weekdays" ? "Every weekday" : r.interval === 1 ? `Every ${unit}` : `Every ${r.interval} ${unit}s`;
    if (repeat === "weekly" && r.weekdays.length) s += ` on ${r.weekdays.map((d) => DAYS[d]).join(", ")}`;
    if (r.until) s += ` until ${r.until}`;
    if (r.count) s += `, ${r.count} times`;
    return s;
  })();

  const save = async () => {
    if (!title.trim()) return toast.error("Give the meeting a title");
    if (!minutes) return toast.error("Duration: use minutes or hours, e.g. 50, 1h20, 1.5h");
    if (repeat === "weekly" && weekdays.length === 0) return toast.error("Pick at least one weekday");
    const peopleList = who.split(",").map((p) => p.trim()).filter(Boolean);
    setSaving(true);
    try {
      if (series) {
        const { kept } = await api.editSeriesPlan(series.series_key, { title, start_time: time, minutes, people: peopleList, topic: topic || null, location: location || null, kind, recurrence: recurrence() ?? undefined, project_id: project || null });
        const stayed = kept === 1 ? "1 meeting with your notes, a rating or a status stayed on its old day." : `${kept} meetings with your notes, a rating or a status stayed on their old days.`;
        toast.success("Series updated", { description: `Future meetings changed; past ones kept ${(project || null) === (series.project_id ?? null) ? "as they were" : "their day and time, and the project changed for them too"}.${kept ? ` ${stayed}` : ""}`, duration: kept ? 10_000 : undefined });
      } else {
        const r = await api.scheduleMeeting({ title, day, start_time: time, minutes, people: peopleList, topic: topic || null, location: location || null, kind, project_id: project || null, recurrence: recurrence(), note: repeat === "never" ? note.trim() : "" });
        toast.success(r.series_key ? "Recurring meeting added 🔁" : "Meeting added 📅", { description: `${title} · ${r.cadence ?? day} · ${formatMinutes(minutes)} at ${time}` });
      }
      invalidateTime(qc);
      void qc.invalidateQueries({ queryKey: ["series"] });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="log-call schedule"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && void save()}
    >
      <div className="lc-head">
        <CalendarPlus size={18} />
        <h3>{series ? "Edit recurring meeting" : "New meeting"}</h3>
        <div className="segmented" style={{ marginLeft: "auto" }}>
          {(["meeting", "call"] as const).map((k) => (
            <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "meeting" ? "Meeting" : "Call"}
            </button>
          ))}
        </div>
      </div>

      <label className="lc-field">
        <span>Title</span>
        <input className="input" autoFocus value={title} placeholder="e.g. Team stand-up, 1:1 with Priya, Sprint planning" onChange={(e) => setTitle(e.target.value)} />
      </label>

      <div className="lc-row">
        {!series && (
          <label className="lc-field">
            <span>{repeat === "never" ? "Day" : "Starts"}</span>
            <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
          </label>
        )}
        <label className="lc-field">
          <span>
            <Clock size={14} /> Start
          </span>
          <TimeField label="Start time" value={time} onChange={setTime} />
        </label>
        <label className="lc-field">
          <span>Duration</span>
          <input className={cx("input", !minutes && duration && "invalid")} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="e.g. 50, 1h20" aria-label="Duration" />
        </label>
      </div>
      <div className="lc-quick">
        {QUICK.map((m) => (
          <button type="button" key={m} className="filter-chip" aria-pressed={minutes === m} onClick={() => setDuration(formatMinutes(m))}>
            {formatMinutes(m)}
          </button>
        ))}
        {minutes && !QUICK.includes(minutes) && <span className="chip accent">{formatMinutes(minutes)}</span>}
      </div>

      {!series && (
        <div className="lc-quick" role="group" aria-label="Quick repeat">
          {QUICK_REPEATS.map((q) => {
            const label = q.label(DAYS[weekdayOf(day)]!);
            const on = q.match(repeat, interval, weekdays, weekdayOf(day));
            return (
              <button
                type="button"
                key={q.id}
                className="filter-chip"
                aria-pressed={on}
                onClick={() => {
                  setRepeat(q.repeat);
                  setInterval(q.interval);
                  if (q.repeat === "weekly") setWeekdays([weekdayOf(day)]);
                }}
              >
                {label}
              </button>
            );
          })}
        </div>
      )}
      <div className="lc-field">
        <span>
          <Repeat size={14} /> Repeat
        </span>
        <div className="segmented" role="group" aria-label="Repeat">
          {(["never", "daily", "weekdays", "weekly", "monthly"] as Repeat[]).map((r) => (
            <button type="button" key={r} aria-pressed={repeat === r} onClick={() => setRepeat(r)} disabled={!!series && r === "never"}>
              {{ never: "Once", daily: "Daily", weekdays: "Weekdays", weekly: "Weekly", monthly: "Monthly" }[r]}
            </button>
          ))}
        </div>
      </div>
      {repeat !== "never" && (
        <div className="repeat-box">
          {repeat !== "weekdays" && (
            <label className="inline-field">
              Every
              <input className="input" type="number" min={1} max={52} value={interval} onChange={(e) => setInterval(Number(e.target.value) || 1)} aria-label="Repeat interval" />
              {{ daily: "day(s)", weekly: "week(s)", monthly: "month(s)" }[repeat as "daily" | "weekly" | "monthly"]}
            </label>
          )}
          {repeat === "weekly" && (
            <div className="weekday-picker" role="group" aria-label="Weekdays">
              {DAYS.map((d, i) => (
                <button type="button" key={d} aria-pressed={weekdays.includes(i)} onClick={() => setWeekdays(weekdays.includes(i) ? weekdays.filter((x) => x !== i) : [...weekdays, i].sort())}>
                  {d.slice(0, 2)}
                </button>
              ))}
            </div>
          )}
          <div className="inline-field">
            Ends
            <select className="select" value={ends} onChange={(e) => setEnds(e.target.value as Ends)} aria-label="Ends">
              <option value="never">never</option>
              <option value="on">on a date</option>
              <option value="after">after a number of times</option>
            </select>
            {ends === "on" && <input className="input" type="date" value={until} min={day} onChange={(e) => setUntil(e.target.value)} aria-label="End date" />}
            {ends === "after" && (
              <>
                <input className="input" type="number" min={1} max={1000} value={count} onChange={(e) => setCount(Number(e.target.value) || 1)} aria-label="Number of times" />
                times
              </>
            )}
          </div>
        </div>
      )}

      <div className="lc-row">
        <label className="lc-field">
          <span>
            <UserRound size={14} /> With
          </span>
          <input className="input" list="schedule-people" value={who} placeholder="Names, comma separated" onChange={(e) => setWho(e.target.value)} />
          <datalist id="schedule-people">
            {people.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        </label>
        <label className="lc-field">
          <span>Topic</span>
          <input className="input" list="schedule-topics" value={topic} placeholder="e.g. Retrieval" onChange={(e) => setTopic(e.target.value)} />
          <datalist id="schedule-topics">
            {topics.map((t) => (
              <option key={t.id} value={t.name} />
            ))}
          </datalist>
        </label>
      </div>
      <div className="lc-row">
        <label className="lc-field">
          <span>
            <MapPin size={14} /> Where
          </span>
          <input className="input" value={location} placeholder="Room, Teams link … (optional)" onChange={(e) => setLocation(e.target.value)} />
        </label>
        <ProjectField value={project} onChange={setProject} />
      </div>
      {!series && repeat === "never" && (
        <label className="lc-field">
          <span>Notes</span>
          <textarea className="input" rows={3} value={note} placeholder="Agenda or what to cover (optional)" onChange={(e) => setNote(e.target.value)} aria-label="Notes" style={{ resize: "vertical" }} />
        </label>
      )}

      <div className="lc-foot">
        <span className="schedule-summary">
          {summary} · {minutes ? formatMinutes(minutes) : "?"} at {time}
        </span>
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={saving}>
          <Check /> {series ? "Save changes" : "Add meeting"}
        </button>
      </div>
    </form>
  );
}
