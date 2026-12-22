import { openTidy } from "../../lib/noteTidy";
import { saveInTurn, useGiveBack } from "../../lib/saveInTurn";
import {
  
  
  
  
  
  
  
  useDroppable } from "@dnd-kit/core";
import {
  
  
  
  CalendarClock,
  CalendarPlus,
  
  
  
  
  
  
  
  Phone,
  Plus,
  Sparkles,
  Wand2,
  X } from "lucide-react";
import { useEffect,  useRef, useState } from "react";
import { toast } from "sonner";
import { MeetingRow } from "../../components/meetings";
import { Kbd } from "../../components/primitives";
import { api } from "../../lib/api";
import { invalidateTasks, queryClient } from "../../lib/queries";
import { useAutosave } from "../../lib/autosave";
import { type AddDefaults, quickAdd, whereItWent } from "../../lib/quickAdd";
import { STATUS_LABEL,  type DailyReview, type Meeting, type Task, type TaskStatus } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import {  cx, formatMinutes,       prettyDay, splitEstimate } from "../../lib/util";
import "../../styles/planning.css";
import { MOD } from "../../lib/platform";

const GETTING_STARTED_KEY = "ppos.gettingStarted.dismissed";

/** A few first steps, shown only while the workspace has no tasks; "Dismiss" keeps it away for good. */
export function GettingStarted({ empty }: { empty: boolean }) {
  const ui = useUi();
  const [hidden, setHidden] = useState(() => {
    try {
      return localStorage.getItem(GETTING_STARTED_KEY) === "1";
    } catch {
      return false;
    }
  });
  if (!empty || hidden) return null;
  const dismiss = () => {
    setHidden(true);
    try {
      localStorage.setItem(GETTING_STARTED_KEY, "1");
    } catch {
      /* private window: it comes back next time */
    }
  };
  return (
    <section className="card getting-started" aria-label="Getting started">
      <div className="tray-head">
        <h3>
          <Sparkles size={16} /> Getting started
        </h3>
        <button className="btn icon sm ghost" aria-label="Dismiss getting started" onClick={dismiss}>
          <X />
        </button>
      </div>
      <ol>
        <li>
          <button className="link-btn" onClick={() => ui.openCapture()}>
            Capture a task
          </button>{" "}
          — press <Kbd>C</Kbd> anywhere and type, for example <code>Call the dentist ~15m @tomorrow</code>.
        </li>
        <li>
          <button className="link-btn" onClick={() => ui.openPalette()}>
            Open the command menu
          </button>{" "}
          with <Kbd>{MOD}</Kbd> <Kbd>K</Kbd> to search, jump anywhere, or say <code>move … to friday</code>.
        </li>
        <li>Plan the day: drag work from the Backlog into Planned, or give it a day with <code>@today</code>. Starred tasks are your top three.</li>
        <li>Close the day with the end-of-day review below, and look back each Friday in Week → Weekly review.</li>
      </ol>
      <button className="btn sm" onClick={dismiss}>
        Got it
      </button>
    </section>
  );
}

export function DroppableColumn({ id, active, children }: { id: string; active: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data: { container: id } });
  return (
    <section ref={setNodeRef} className={cx("column", active && "drop-active")} aria-label={STATUS_LABEL[id as TaskStatus]}>
      {children}
    </section>
  );
}

export function DroppablePanel({ id, active, children }: { id: string; active: boolean; children: React.ReactNode }) {
  const { setNodeRef } = useDroppable({ id, data: { container: id } });
  return (
    <section ref={setNodeRef} className={cx("tray-panel", active && "drop-active")} aria-label="Backlog">
      {children}
    </section>
  );
}

export function ObjectiveInput({ day, value }: { day: string; value: string }) {
  const [v, setV] = useState(value);
  // the day can change under a half-typed objective (midnight): the remount saves it to the day it was typed for
  const pending = useRef({ v, value, day });
  pending.current = { v, value, day };
  useEffect(
    () => () => {
      const p = pending.current;
      if (p.v !== p.value) void api.updateDay(p.day, { objective: p.v }).then(() => queryClient.invalidateQueries({ queryKey: ["today"] }));
    },
    [],
  );
  return (
    <input
      className="objective-input"
      value={v}
      placeholder="Set today’s objective — what would make today a win?"
      aria-label="Daily objective"
      onChange={(e) => setV(e.target.value)}
      onBlur={() => {
        if (v === value) return;
        pending.current = { v, value: v, day }; // saved: the unmount flush has nothing left to do
        void api.updateDay(day, { objective: v }).then(() => queryClient.invalidateQueries({ queryKey: ["today"] }));
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

export function CapacityInput({ day, value }: { day: string; value: number }) {
  return (
    <input
      key={`${day}-${value}`}
      className="capacity-input tnum"
      type="number"
      min={0}
      max={24}
      step={0.5}
      defaultValue={Math.round(value / 6) / 10}
      aria-label="Capacity in hours"
      title="Focus capacity (hours)"
      onBlur={(e) => {
        const mins = Math.round(Number(e.target.value) * 60);
        if (mins !== value && mins >= 0 && mins <= 1440) api.updateDay(day, { capacity_minutes: mins }).then(() => invalidateTasks());
      }}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

/**
 * Quick add. The text goes through quick capture, so #tags, !priority, ~estimate, @day and
 * +project work here too; `defaults` (the day or project of the list it sits in) fill the rest.
 */
export function AddRow({ defaults, onAdd, placeholder = "Add task", autoFocus }: { defaults?: AddDefaults; placeholder?: string; autoFocus?: boolean; onAdd?: (title: string, estimate: number | null) => Promise<unknown> }) {
  const ui = useUi();
  const [value, setValue] = useState("");
  const giveBack = useGiveBack(value, setValue);
  const add = async (text: string): Promise<boolean> => {
    if (onAdd) {
      // a list with its own way of creating (e.g. linking to a goal): only "~50m" is understood
      const { title, minutes } = splitEstimate(text);
      await onAdd(title, minutes);
      return true;
    }
    const task = await quickAdd(text, defaults ?? {});
    if (task && task !== "elsewhere") {
      const went = whereItWent(task, defaults ?? {});
      if (went) toast.success(went.label, { description: task.title, action: { label: "Open", onClick: () => ui.navigate(went.view) } });
    }
    return task !== null;
  };
  return (
    <label className="add-row">
      <Plus />
      <input
        value={value}
        placeholder={placeholder}
        aria-label={placeholder}
        autoFocus={autoFocus}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing || !value.trim()) return;
          const text = value;
          setValue("");
          void saveInTurn({ lane: `add:${placeholder}:${defaults?.scheduled_date ?? ""}:${defaults?.project_id ?? ""}`, text, save: () => add(text), putBack: giveBack(text) });
        }}
      />
    </label>
  );
}

const REVIEW_FIELDS: { key: keyof Omit<DailyReview, "completed_at">; label: string; placeholder: string; full?: boolean }[] = [
  { key: "wins", label: "Wins", placeholder: "What went well? What are you proud of?" },
  { key: "learning", label: "What I learned", placeholder: "Insights, techniques, surprises…" },
  { key: "unfinished", label: "Unfinished", placeholder: "What didn’t get done, and why?" },
  { key: "blockers", label: "Blockers", placeholder: "What slowed you down?" },
  { key: "tomorrow_first_task", label: "Tomorrow’s first task", placeholder: "The one thing to start with", full: true },
];

export function ReviewCard({ day, review, tasks }: { day: string; review: DailyReview; tasks: Task[] }) {
  const [form, setForm] = useState<Omit<DailyReview, "completed_at">>(review);
  const completed = tasks.filter((t) => t.status === "done");
  // What you type is kept: saved a moment after you stop, and when the card closes or you leave.
  const autosave = useAutosave(form, async (f) => {
    await api.saveReview(day, f);
    void queryClient.invalidateQueries({ queryKey: ["today"] }); // so reopening the card shows what was saved
  });

  const save = async (complete: boolean) => {
    await api.saveReview(day, { ...form, complete });
    autosave.markSaved();
    void queryClient.invalidateQueries({ queryKey: ["today"] });
    toast.success(complete ? "🌙 Day closed. See you tomorrow." : "Review saved");
  };

  return (
    <section className="card review-card">
      <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12 }}>
        <div>
          <h3 style={{ fontSize: "1.2143rem", fontWeight: 650 }}>End-of-day review</h3>
          <div className="muted" style={{ fontSize: "0.9286rem", marginTop: 2 }}>
            {completed.length} completed ·{" "}
            {completed
              .slice(0, 4)
              .map((t) => t.title)
              .join(" · ") || "nothing completed yet"}
          </div>
        </div>
        <button
          className="btn"
          onClick={async () => {
            const d = await api.reviewDraft(day);
            setForm((f) => ({
              ...f,
              unfinished: f.unfinished || d.unfinished,
              blockers: f.blockers || d.blockers,
              tomorrow_first_task: f.tomorrow_first_task || d.tomorrow_first_task,
            }));
            toast("Pre-filled from today’s board");
          }}
        >
          <Wand2 /> Pre-fill from today
        </button>
      </div>
      <div className="review-grid">
        {REVIEW_FIELDS.map(({ key, label, placeholder, full }) => (
          <label key={key} className={full ? "full" : undefined}>
            {label}
            {full ? (
              <input className="input" value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            ) : (
              <textarea className="textarea" rows={3} value={form[key]} placeholder={placeholder} onChange={(e) => setForm({ ...form, [key]: e.target.value })} />
            )}
          </label>
        ))}
      </div>
      {new Date(`${day}T12:00:00`).getDay() === 5 && (
        <p className="review-tidy faint">
          Weekly tidy:{" "}
          <button type="button" className="link-btn" onClick={openTidy}>
            Tidy the Inbox
          </button>
          , a few minutes to give new notes a home.
        </p>
      )}
      <div style={{ display: "flex", gap: 8, marginTop: 16, alignItems: "center" }}>
        <button className="btn primary" onClick={() => save(true)}>
          <Sparkles /> Complete review
        </button>
        <button className="btn ghost" onClick={() => save(false)}>
          Save draft
        </button>
        {review.completed_at && <span className="faint" style={{ fontSize: "0.8571rem" }}>Completed {new Date(review.completed_at).toLocaleTimeString()}</span>}
      </div>
    </section>
  );
}

export function TodayMeetings({ day, isToday, meetings, minutes }: { day: string; isToday: boolean; meetings: Meeting[]; minutes: number }) {
  const ui = useUi();
  const [open, setOpen] = useState(true);
  return (
    <section className="card" style={{ padding: "10px 12px", marginBottom: 16 }}>
      <div className="tray-head" style={{ padding: "0 2px 6px" }}>
        <button className="btn sm ghost" style={{ paddingLeft: 2 }} onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <CalendarClock /> <strong>{isToday ? "Meetings today" : `Meetings · ${prettyDay(day)}`}</strong>
          <span className="faint">
            {meetings.length} · {formatMinutes(minutes)}
          </span>
        </button>
        <div style={{ display: "flex", gap: 4 }}>
          <button className="btn sm ghost" onClick={() => ui.navigate("meetings")}>
            Insights
          </button>
          <button className="btn sm ghost" onClick={() => ui.openLogCall()}>
            <Phone /> Log call
          </button>
          <button className="btn sm" onClick={() => ui.openScheduleMeeting({ day })}>
            <CalendarPlus /> Add meeting
          </button>
        </div>
      </div>
      {open &&
        (meetings.length === 0 ? (
          <div className="faint" style={{ fontSize: "0.8929rem", padding: "2px 4px 4px" }}>
            No meetings {isToday ? "today" : "on this day"} — a full day for focus. Use “Add meeting” for one-time or recurring meetings.
          </div>
        ) : (
          <div className="meeting-list">
            {meetings.map((m) => (
              <MeetingRow key={m.id} m={m} />
            ))}
          </div>
        ))}
    </section>
  );
}
