import { keyLabel } from "../../lib/keymap";
import { errorText } from "../../lib/errors";
import { openTidy } from "../../lib/noteTidy";
import { underWay } from "../../lib/addsUnderWay";
import { dropDraft, putDraft, readDrafts, saveInTurn, sendKey, useDraft } from "../../lib/saveInTurn";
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
import { useState } from "react";
import { toast } from "sonner";
import { MeetingRow } from "../../components/meetings";
import { Kbd, Keys } from "../../components/primitives";
import { api } from "../../lib/api";
import { invalidateTasks, queryClient } from "../../lib/queries";
import { useKeptField } from "../../lib/useKeptField";
import { type AddDefaults, quickAdd, whereItWent } from "../../lib/quickAdd";
import { STATUS_LABEL,  type DailyReview, type Meeting, type Task, type TaskStatus } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import {  cx, formatMinutes,       prettyDay, splitEstimate } from "../../lib/util";
import "../../styles/planning.css";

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
          — press <Kbd>{keyLabel("app.capture") || "New capture"}</Kbd> anywhere and type, for example <code>Call the dentist ~15m @tomorrow</code>.
        </li>
        <li>
          <button className="link-btn" onClick={() => ui.openPalette()}>
            Open the command menu
          </button>{" "}
          with <Keys combo={keyLabel("app.palette") || "Search"} /> to search, jump anywhere, or say <code>move … to friday</code>.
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
  const field = useKeptField("day.objective", day, value);
  return (
    <textarea
      rows={1}
      className="objective-input"
      ref={field.ref}
      value={field.value}
      placeholder="Set today’s objective — what would make today a win?"
      aria-label="Daily objective"
      onChange={(e) => field.change(e.target.value.replace(/\s*\n\s*/g, " "))}
      onBlur={() => void field.flush()}
      onKeyDown={(e) => {
        if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
        e.preventDefault(); // one line: Enter means done
        e.currentTarget.blur();
      }}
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
export function AddRow({ defaults, onAdd, placeholder = "Add task", autoFocus, box = "" }: { box?: string; defaults?: AddDefaults; placeholder?: string; autoFocus?: boolean; onAdd?: (title: string, estimate: number | null) => Promise<unknown> }) {
  const ui = useUi();
  const lane = `add:${placeholder}:${defaults?.scheduled_date ?? ""}:${defaults?.project_id ?? ""}:${box}`;
  const [value, setValue] = useDraft(lane);
  const add = async (text: string, key: string): Promise<boolean> => {
    if (onAdd) {
      // a list with its own way of creating (e.g. linking to a goal): only "~50m" is understood
      const { title, minutes } = splitEstimate(text);
      await onAdd(title, minutes);
      return true;
    }
    const task = await quickAdd(text, defaults ?? {}, key);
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
          const key = sendKey(lane, text);
          setValue("");
          let failed = false;
          let kept = false; // the text waits in this browser
          const save = async () => {
            if (kept && !readDrafts(lane).includes(text)) return true; // sent or cleared meanwhile, here or in another window
            const ok = await add(text, key).catch((err: unknown) => {
              failed = true;
              throw err;
            });
            if (!ok) failed = true;
            else if (failed) dropDraft(lane, text); // "Try again" saved what waits in the box
            return ok;
          };
          // back into its box (unless something else is in it), and kept there; a box that is gone is also offered again
          const putBack = () => {
            failed = true;
            const shows = putDraft(lane, text, key);
            kept = readDrafts(lane).includes(text);
            return shows;
          };
          const settled = underWay({ lane, text, key });
          void saveInTurn({ lane, text, save, putBack }).finally(settled);
        }}
      />
    </label>
  );
}

const REVIEW_FIELDS: { key: "wins" | "learning" | "unfinished" | "blockers" | "tomorrow_first_task"; label: string; placeholder: string; full?: boolean }[] = [
  { key: "wins", label: "Wins", placeholder: "What went well? What are you proud of?" },
  { key: "learning", label: "What I learned", placeholder: "Insights, techniques, surprises…" },
  { key: "unfinished", label: "Unfinished", placeholder: "What didn’t get done, and why?" },
  { key: "blockers", label: "Blockers", placeholder: "What slowed you down?" },
  { key: "tomorrow_first_task", label: "Tomorrow’s first task", placeholder: "The one thing to start with", full: true },
];

export function ReviewCard({ day, review, tasks }: { day: string; review: DailyReview; tasks: Task[] }) {
  const completed = tasks.filter((t) => t.status === "done");
  // What you type is kept: saved a moment after you stop, and sent again if that fails.
  const fields = {
    wins: useKeptField("day.wins", day, review.wins),
    learning: useKeptField("day.learning", day, review.learning),
    unfinished: useKeptField("day.unfinished", day, review.unfinished),
    blockers: useKeptField("day.blockers", day, review.blockers),
    tomorrow_first_task: useKeptField("day.tomorrow_first_task", day, review.tomorrow_first_task),
  };

  const save = async (complete: boolean) => {
    await Promise.all(Object.values(fields).map((f) => f.flush()));
    try {
      await api.saveReview(day, { complete });
    } catch (e) {
      toast.error(errorText(e));
      return;
    }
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
            for (const k of ["unfinished", "blockers", "tomorrow_first_task"] as const) if (!fields[k].value && d[k]) fields[k].change(d[k]);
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
              <input className="input" ref={fields[key].ref} value={fields[key].value} placeholder={placeholder} onChange={(e) => fields[key].change(e.target.value)} onBlur={() => void fields[key].flush()} />
            ) : (
              <textarea className="textarea" rows={3} ref={fields[key].ref} value={fields[key].value} placeholder={placeholder} onChange={(e) => fields[key].change(e.target.value)} onBlur={() => void fields[key].flush()} />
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

export function TodayMeetings({ day, isToday, meetings, minutes, dayOff }: { day: string; isToday: boolean; meetings: Meeting[]; minutes: number; dayOff: boolean }) {
  const ui = useUi();
  // a day off with nothing on it is one line, until it is opened
  const [chosen, setChosen] = useState<boolean | null>(null);
  const open = chosen ?? (!dayOff || meetings.length > 0);
  return (
    <section className={cx("card today-card", !open && "folded")}>
      <div className="tray-head">
        <button className="btn sm ghost" style={{ paddingLeft: 2 }} onClick={() => setChosen(!open)} aria-expanded={open}>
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
