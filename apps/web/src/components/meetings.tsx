import { TimeField } from "./TimeField";
import { useQueryClient } from "@tanstack/react-query";
import { Check, Clock, Pencil, Phone, Repeat, Star, Trash2, UserRound, Users, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTime, usePeople, useTopics } from "../lib/queries";
import type { Attendance, Meeting } from "../lib/types";
import { clockTime, cx, formatMinutes, isoDay, parseDuration, zonedInstant } from "../lib/util";
import { TextPromptDialog } from "./ConfirmDialog";
import { EditMeetingDialog } from "./MeetingDialogs";
import { MeetingNoteButton } from "./notes/MeetingNoteButton";
import { PrepareButton } from "./prepare/PrepareButton";
import { Dialog, Kbd } from "./primitives";
import { ProjectChip, ProjectField } from "./ProjectOptions";
import "../styles/work-growth.css";
import { tryUndo } from "../lib/tryUndo";

const ATTENDANCE: { value: Attendance; label: string }[] = [
  { value: "attended", label: "Attend" },
  { value: "partial", label: "Partly" },
  { value: "skipped", label: "Skip" },
];

export function Stars({ value, onChange, size = 15, label = "Value rating" }: { value: number | null; onChange: (v: number | null) => void; size?: number; label?: string }) {
  const [hover, setHover] = useState<number | null>(null);
  const shown = hover ?? value ?? 0;
  const ref = useRef<HTMLSpanElement>(null);
  // one Tab stop for the group (the chosen star, else the first); the arrow keys move and choose, like any radio group
  const stop = value ?? 1;
  const choose = (n: number) => {
    onChange(n);
    requestAnimationFrame(() => ref.current?.querySelectorAll<HTMLElement>('[role="radio"]')[n - 1]?.focus());
  };
  const onKey = (e: React.KeyboardEvent) => {
    const at = value ?? 0;
    if (e.key === "ArrowRight" || e.key === "ArrowUp") choose(Math.min(5, at + 1) || 1);
    else if (e.key === "ArrowLeft" || e.key === "ArrowDown") choose(Math.max(1, at - 1) || 1);
    else if (e.key === "Home") choose(1);
    else if (e.key === "End") choose(5);
    else if ((e.key === "Backspace" || e.key === "Delete") && value !== null) onChange(null);
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  return (
    <span className="stars" ref={ref} role="radiogroup" aria-label={label} onMouseLeave={() => setHover(null)} onKeyDown={onKey}>
      {[1, 2, 3, 4, 5].map((n) => (
        <button
          key={n}
          type="button"
          role="radio"
          aria-checked={value === n}
          aria-label={`${n} of 5 stars`}
          tabIndex={n === stop ? 0 : -1}
          className={cx(n <= shown && "on")}
          onMouseEnter={() => setHover(n)}
          onClick={(e) => {
            e.stopPropagation();
            onChange(value === n ? null : n);
          }}
        >
          <Star size={size} fill={n <= shown ? "currentColor" : "none"} />
        </button>
      ))}
    </span>
  );
}

export function MeetingRow({ m, compact }: { m: Meeting; compact?: boolean }) {
  const qc = useQueryClient();
  const ended = new Date(m.end_at).getTime() < Date.now();
  const update = async (changes: Parameters<typeof api.updateMeeting>[1]) => {
    try {
      await api.updateMeeting(m.id, changes);
      invalidateTime(qc);
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const skipped = m.effective_status === "skipped";
  const cancelled = !!m.source_cancelled;
  const [editing, setEditing] = useState(false);
  const [partly, setPartly] = useState(false);
  const remove = async () => {
    try {
      await api.deleteMeeting(m.id);
      invalidateTime(qc);
      toast(`Removed “${m.title}”`, {
        // the same record comes back, with its notes, people, rating and attendance
        action: {
          label: "Undo",
          onClick: () => tryUndo(() => api
              .restoreMeeting(m.id)
              .then(() => invalidateTime(qc))),
        },
      });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <div className={cx("meeting-row", skipped && "skipped", cancelled && "cancelled", m.kind === "call" && "call")} data-meeting-id={m.id}>
      <div className="m-time tnum">
        {m.all_day ? "All day" : clockTime(m.start_at)}
        {!m.all_day && <span>{formatMinutes(m.duration_minutes)}</span>}
      </div>
      <div className="m-main">
        <div className="m-title">
          {m.kind === "call" ? <Phone size={13} /> : m.series_key ? <Repeat size={13} /> : null}
          <span>{m.title}</span>
          {cancelled && <span className="chip warn">Cancelled in calendar</span>}
          {m.off_pattern && (
            <span className="chip" title="The series no longer has this day. It stayed because it has your notes, a rating or a status.">
              Kept: the series changed
            </span>
          )}
        </div>
        {!compact && (
          <div className="m-meta">
            {m.people.length > 0 && (
              <span>
                <Users size={12} /> {m.people.join(", ")}
              </span>
            )}
            {m.topic && <span className="chip accent">{m.topic}</span>}
            <ProjectChip id={m.project_id} />
            {m.cadence && <span>{m.cadence}</span>}
            {m.series_default_status === "skipped" && m.status === null && <span className="chip">Series skipped</span>}
            {m.location && <span>{m.location}</span>}
            {m.note.trim() && <span className="m-note">{m.note.trim().length > 90 ? `${m.note.trim().slice(0, 89)}…` : m.note.trim()}</span>}
          </div>
        )}
      </div>
      {!m.all_day && (
        <div className="m-actions">
          <div className="segmented mini" role="group" aria-label={`Attendance for ${m.title}`}>
            {ATTENDANCE.map((a) => (
              <button
                key={a.value}
                aria-pressed={!m.upcoming && m.effective_status === a.value}
                onClick={() => {
                  if (a.value === "partial") setPartly(true);
                  else void update({ status: a.value });
                }}
              >
                {a.label}
              </button>
            ))}
          </div>
          <span className="m-stars-slot">{(ended || m.rating !== null) && !skipped && <Stars value={m.rating} onChange={(v) => void update({ rating: v })} />}</span>
          <span className="m-icons">
            <PrepareButton m={m} />
            <MeetingNoteButton m={m} />
            <button className="btn icon sm ghost" aria-label={`Edit ${m.title}`} title="Edit title, time, people and notes" onClick={() => setEditing(true)}>
              <Pencil />
            </button>
            {m.source === "manual" && (
              <button className="btn icon sm ghost" aria-label="Delete" onClick={() => void remove()}>
                <Trash2 />
              </button>
            )}
          </span>
        </div>
      )}
      {m.all_day && (
        <div className="m-actions">
          <PrepareButton m={m} />
          <MeetingNoteButton m={m} />
        </div>
      )}
      <EditMeetingDialog id={m.id} open={editing} onClose={() => setEditing(false)} />
      <TextPromptDialog
        open={partly}
        title="Partly attended"
        label={`Minutes you attended (0–${m.duration_minutes})`}
        initial={String(Math.round(m.duration_minutes / 2))}
        inputMode="numeric"
        submitLabel="Save"
        validate={(v) => {
          const n = Number(v.trim());
          if (!v.trim() || !Number.isInteger(n) || n < 0) return "Enter a whole number of minutes, e.g. 20";
          if (n > m.duration_minutes) return `The meeting only lasted ${m.duration_minutes} minutes`;
          return null;
        }}
        onSubmit={async (v) => {
          await update({ status: "partial", attended_minutes: Number(v.trim()) });
          setPartly(false);
        }}
        onClose={() => setPartly(false)}
      />
    </div>
  );
}

export interface CallDraft {
  start?: string; // ISO instant
  minutes?: number;
  people?: string[]; // prefilled, e.g. from a person's page
}

/** Log a call or ad-hoc meeting: who, what, when, how long — keyboard friendly. */
export function LogCallDialog({ open, draft, onClose }: { open: boolean; draft?: CallDraft; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Log a call" width={560}>
      {open && <LogCallBody draft={draft} onClose={onClose} />}
    </Dialog>
  );
}

function LogCallBody({ draft, onClose }: { draft?: CallDraft; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: people = [] } = usePeople();
  const { data: topics = [] } = useTopics();
  const startDate = draft?.start ? new Date(draft.start) : new Date(Date.now() - 30 * 60_000);
  const [who, setWho] = useState<string[]>(draft?.people ?? []);
  const [whoInput, setWhoInput] = useState("");
  const [title, setTitle] = useState("");
  const [topic, setTopic] = useState("");
  const [project, setProject] = useState("");
  const [day, setDay] = useState(isoDay(startDate));
  const [time, setTime] = useState(clockTime(startDate).replace(/\s?[AP]M$/i, ""));
  const [duration, setDuration] = useState(formatMinutes(draft?.minutes ?? 30).replace(" ", ""));
  const [note, setNote] = useState("");
  const minutes = parseDuration(duration);
  const setMinutes = (m: number) => setDuration(formatMinutes(m).replace(" ", ""));
  const [rating, setRating] = useState<number | null>(null);
  const [kind, setKind] = useState<"call" | "meeting">("call");
  const whoRef = useRef<HTMLInputElement>(null);

  useEffect(() => whoRef.current?.focus(), []);

  const addPerson = (name: string) => {
    const n = name.trim().replace(/,$/, "");
    if (n && !who.some((w) => w.toLowerCase() === n.toLowerCase())) setWho([...who, n]);
    setWhoInput("");
  };

  const save = async () => {
    const people = whoInput.trim() ? [...who, whoInput.trim()] : who;
    if (people.length === 0 && !title.trim()) {
      toast.error("Add who you talked to or what it was about");
      return;
    }
    if (!minutes) {
      toast.error("Duration: use minutes or hours, e.g. 30, 1h20, 1.5h");
      return;
    }
    try {
      const hhmm = /^\d{1,2}:\d{2}$/.test(time) ? time : "09:00";
      await api.logCall({ title, people, topic: topic || null, project_id: project || null, start_at: zonedInstant(day, hhmm), minutes, rating, kind, note: note.trim() });
      invalidateTime(qc);
      toast.success(kind === "call" ? "Call logged" : "Meeting logged", { description: `${people.join(", ") || title} · ${formatMinutes(minutes)}` });
      onClose();
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  const recentPeople = people.filter((p) => !who.includes(p.name)).slice(0, 6);
  return (
    <form
      className="log-call"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => {
        if ((e.metaKey || e.ctrlKey) && e.key === "Enter") void save();
      }}
    >
      <div className="lc-head">
        <Phone size={18} />
        <h3>Log a call</h3>
        <div className="segmented" style={{ marginLeft: "auto" }}>
          {(["call", "meeting"] as const).map((k) => (
            <button type="button" key={k} aria-pressed={kind === k} onClick={() => setKind(k)}>
              {k === "call" ? "Call" : "Meeting"}
            </button>
          ))}
        </div>
      </div>

      <label className="lc-field">
        <span>
          <UserRound size={14} /> With
        </span>
        <div className="people-input">
          {who.map((w) => (
            <span key={w} className="chip accent">
              {w}
              <button type="button" aria-label={`Remove ${w}`} onClick={() => setWho(who.filter((x) => x !== w))}>
                <X size={11} />
              </button>
            </span>
          ))}
          <input
            ref={whoRef}
            value={whoInput}
            list="people-list"
            placeholder={who.length ? "Add another…" : "Name — Enter or comma to add"}
            onChange={(e) => (e.target.value.endsWith(",") ? addPerson(e.target.value) : setWhoInput(e.target.value))}
            onKeyDown={(e) => {
              if (e.key === "Enter" && whoInput.trim()) {
                e.preventDefault();
                addPerson(whoInput);
              } else if (e.key === "Backspace" && !whoInput && who.length) setWho(who.slice(0, -1));
            }}
          />
          <datalist id="people-list">
            {people.map((p) => (
              <option key={p.id} value={p.name} />
            ))}
          </datalist>
        </div>
      </label>
      {recentPeople.length > 0 && (
        <div className="lc-recent">
          {recentPeople.map((p) => (
            <button type="button" key={p.id} className="filter-chip" onClick={() => addPerson(p.name)}>
              + {p.name}
            </button>
          ))}
        </div>
      )}

      <label className="lc-field">
        <span>Purpose</span>
        <input className="input" value={title} placeholder="e.g. ADR review, 1:1, debugging session" onChange={(e) => setTitle(e.target.value)} />
      </label>
      <label className="lc-field">
        <span>Topic</span>
        <input className="input" value={topic} list="topic-list" placeholder="e.g. Retrieval, Hiring, Career" onChange={(e) => setTopic(e.target.value)} />
        <datalist id="topic-list">
          {topics.map((t) => (
            <option key={t.id} value={t.name} />
          ))}
        </datalist>
      </label>
      <ProjectField value={project} onChange={setProject} />
      <div className="lc-row">
        <label className="lc-field">
          <span>Day</span>
          <input className="input" type="date" value={day} onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="lc-field">
          <span>
            <Clock size={14} /> Start
          </span>
          <TimeField label="Start time" value={time} onChange={setTime} />
        </label>
        <label className="lc-field">
          <span>Duration</span>
          <input className={cx("input", !minutes && duration && "invalid")} value={duration} onChange={(e) => setDuration(e.target.value)} placeholder="e.g. 30, 1h20" aria-label="Duration" />
        </label>
      </div>
      <div className="lc-quick">
        {[15, 30, 45, 60, 90].map((m) => (
          <button type="button" key={m} className={cx("filter-chip")} aria-pressed={minutes === m} onClick={() => setMinutes(m)}>
            {formatMinutes(m)}
          </button>
        ))}
      </div>
      <label className="lc-field">
        <span>Notes</span>
        <textarea className="input" rows={3} value={note} placeholder="What was said or decided (optional) — shows on the person's page" onChange={(e) => setNote(e.target.value)} aria-label="Notes" style={{ resize: "vertical" }} />
      </label>
      <div className="lc-field">
        <span>Was it worth it?</span>
        <Stars value={rating} onChange={setRating} size={18} />
      </div>
      <div className="lc-foot">
        <span className="faint" style={{ fontSize: "0.8571rem" }}>
          <Kbd>⌘</Kbd>
          <Kbd>↵</Kbd> save
        </span>
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary">
          <Check /> Log {kind}
        </button>
      </div>
    </form>
  );
}
