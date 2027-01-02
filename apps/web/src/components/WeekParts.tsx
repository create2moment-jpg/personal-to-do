import { objectivesText } from "../lib/keptFields";
import { useKeptField } from "../lib/useKeptField";
import { ChevronDown, ChevronRight, Columns3, LayoutGrid, Maximize2, Minimize2, NotebookPen, Pencil, Plus, RotateCcw, SlidersHorizontal, Target } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Meeting, WeeklyObjective, Week, WeekDay } from "../lib/types";
import { clockTime, cx, formatMinutes } from "../lib/util";
import { DEFAULT_DAY_WEIGHTS, DEFAULT_ROWS, meetingsSummary, type StatusCounts, type StripKey, TRAY_REM } from "../lib/weekModel";
import { SEGMENTS, type Segment, type WeekPrefs } from "../lib/weekPrefs";
import { EmojiPicker } from "./EmojiPicker";
import { StateGlyph } from "./WeekCard";
import { MeetingNoteButton } from "./notes/MeetingNoteButton";
import { PrepareButton } from "./prepare/PrepareButton";

/* ------------------------------------------------------------------ status strip */

const CHIPS: { key: StripKey; label: string; glyph: "new" | "in_progress" | "blocked" | "planned" | "done" }[] = [
  { key: "new", label: "New", glyph: "new" },
  { key: "in_progress", label: "In progress", glyph: "in_progress" },
  { key: "blocked", label: "Blocked", glyph: "blocked" },
  { key: "planned", label: "Planned", glyph: "planned" },
  { key: "done", label: "Done", glyph: "done" },
];

/** Clickable counts for the week. Click focuses a state (the rest dims); click again or Esc clears it. "New" opens the Topics panel. */
export function StatusStrip({ counts, focus, onFocus, onOpenNew }: { counts: StatusCounts; focus: StripKey | null; onFocus: (k: StripKey | null) => void; onOpenNew: () => void }) {
  const label = (k: StripKey) => (k === "overdue" ? "overdue" : CHIPS.find((c) => c.key === k)!.label);
  const announce = focus ? `Focusing on ${label(focus)}: ${counts[focus]} ${counts[focus] === 1 ? "task" : "tasks"}. Other tasks are dimmed. Press Escape to clear.` : "";
  return (
    <div className="wk-strip" role="group" aria-label="Status of this week">
      {CHIPS.map((c) => (
        <button
          key={c.key}
          type="button"
          className={cx("wk-chip", `k-${c.key}`, focus === c.key && "on")}
          aria-pressed={c.key === "new" ? undefined : focus === c.key}
          title={c.key === "new" ? "Topics not planned yet: open them in the Topics panel" : focus === c.key ? "Click to clear the focus" : `Focus ${c.label.toLowerCase()} tasks; the others dim`}
          onClick={() => (c.key === "new" ? onOpenNew() : onFocus(focus === c.key ? null : c.key))}
        >
          <StateGlyph state={c.glyph} size={13} />
          <b>{counts[c.key]}</b> {c.label}
        </button>
      ))}
      {counts.overdue > 0 && (
        <button type="button" className={cx("wk-chip", "k-overdue", focus === "overdue" && "on")} aria-pressed={focus === "overdue"} title="Open tasks planned for a day that has passed" onClick={() => onFocus(focus === "overdue" ? null : "overdue")}>
          <b>{counts.overdue}</b> overdue
        </button>
      )}
      <span role="status" aria-live="polite" className="sr-only">
        {announce}
      </span>
    </div>
  );
}

/* ------------------------------------------------------------------ view controls */

export function WeekControls({ prefs, set, focusMode, onFocus, anyOff }: { prefs: WeekPrefs; set: (p: Partial<WeekPrefs>) => void; focusMode: boolean; onFocus: () => void; anyOff: boolean }) {
  return (
    <div className="wk-controls" role="group" aria-label="View options">
      {anyOff && (
        <div className="segmented mini wk-weekend-toggle" role="group" aria-label="Days shown">
          <button type="button" aria-pressed={prefs.weekend === "hide"} onClick={() => set({ weekend: "hide" })} title="Hide Saturday and Sunday completely: the workdays share the width">
            Mon–Fri
          </button>
          <button type="button" aria-pressed={prefs.weekend !== "hide"} onClick={() => set({ weekend: prefs.weekend === "hide" ? "show" : prefs.weekend })} title="Show all seven days">
            7 days
          </button>
        </div>
      )}
      <div className="segmented mini" role="group" aria-label="Layout">
        <button type="button" aria-pressed={prefs.layout === "lanes"} onClick={() => set({ layout: "lanes" })} title="Status rows by day, filling the screen">
          <Columns3 /> Lanes
        </button>
        <button type="button" aria-pressed={prefs.layout === "cards"} onClick={() => set({ layout: "cards" })} title="One column of cards per day">
          <LayoutGrid /> Cards
        </button>
      </div>
      <ShowMenu prefs={prefs} set={set} anyOff={anyOff} />
      <button type="button" className="btn sm" aria-pressed={focusMode} onClick={onFocus} title="Hide the sidebar, the gadgets and the Topics panel for the widest week (shortcut: \)">
        {focusMode ? <Minimize2 /> : <Maximize2 />} Focus
      </button>
    </div>
  );
}

/** The sizes the user can drag: back to the automatic ones. */
export const LAYOUT_RESET: Partial<WeekPrefs> = { laneRows: DEFAULT_ROWS, trayRem: TRAY_REM.def, dayWeights: [...DEFAULT_DAY_WEIGHTS], gridRem: null, doneRowFolded: false };

/** "Show": what is on screen. The Topics panel (or tray) and each of its segments, the optional columns mode, density, done work, the weekend and Reset layout. */
function ShowMenu({ prefs, set, anyOff }: { prefs: WeekPrefs; set: (p: Partial<WeekPrefs>) => void; anyOff: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        e.stopPropagation();
        root.current?.querySelector("button")?.focus();
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc, true);
    };
  }, [open]);
  const shown = SEGMENTS.filter((s) => !prefs.segmentsOff.includes(s));
  const toggleSeg = (s: Segment) => {
    const off = prefs.segmentsOff.includes(s) ? prefs.segmentsOff.filter((x) => x !== s) : [...prefs.segmentsOff, s];
    if (off.length >= SEGMENTS.length) return;
    set({ segmentsOff: off, ...(prefs.segment === s ? { segment: SEGMENTS.find((x) => !off.includes(x)) ?? "new" } : {}) });
  };
  return (
    <div className="wk-show" ref={root}>
      <button type="button" className="btn sm" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen(!open)} title="Choose what is shown: the Topics panel, done tasks, the weekend and how dense the cards are">
        <SlidersHorizontal /> Show <ChevronDown className="wk-show-caret" />
      </button>
      {open && (
        <div className="wk-show-pop" role="group" aria-label="Show">
          <label className="wk-show-row">
            <input type="checkbox" checked={!prefs.panelHidden} onChange={(e) => set({ panelHidden: !e.target.checked })} /> Topics panel
          </label>
          <div className="wk-show-sub" role="group" aria-label="Topics segments">
            {SEGMENTS.map((s) => (
              <label key={s} className="wk-show-row">
                <input type="checkbox" checked={!prefs.segmentsOff.includes(s)} disabled={prefs.panelHidden || (shown.length === 1 && shown[0] === s)} onChange={() => toggleSeg(s)} /> {SEGMENT_NAME[s]}
              </label>
            ))}
          </div>
          <label className="wk-show-row wk-show-ultra" title="On a very wide screen (3000 px and more) the Topics segments sit side by side instead of as tabs">
            <input type="checkbox" checked={prefs.segmentColumns} disabled={prefs.panelHidden || prefs.layout === "lanes"} onChange={(e) => set({ segmentColumns: e.target.checked })} /> Segments as columns <span className="faint">(Cards, 3000 px+)</span>
          </label>
          <div className="wk-show-view">
            <div className="segmented mini" role="group" aria-label="Density">
              {(["comfortable", "compact"] as const).map((d) => (
                <button key={d} type="button" aria-pressed={prefs.density === d} onClick={() => set({ density: d })}>
                  {d === "comfortable" ? "Comfortable" : "Compact"}
                </button>
              ))}
            </div>
            <button type="button" className="btn sm" aria-pressed={prefs.hideDone} onClick={() => set({ hideDone: !prefs.hideDone })} title="Hide finished tasks from the days (the Done chip keeps counting)">
              Hide done
            </button>
            {anyOff && (
              <label className="wk-weekend">
                <span>Weekend</span>
                <select className="select" aria-label="Weekend" value={prefs.weekend} onChange={(e) => set({ weekend: e.target.value as WeekPrefs["weekend"] })}>
                  <option value="auto">auto</option>
                  <option value="show">show</option>
                  <option value="fold">fold</option>
                  <option value="hide">hide</option>
                </select>
              </label>
            )}
          </div>
          <div className="wk-show-foot">
            <button type="button" className="btn sm" onClick={() => set(LAYOUT_RESET)} title="Row heights, day widths, the tray and the day height go back to automatic">
              <RotateCcw /> Reset layout
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

const SEGMENT_NAME: Record<Segment, string> = { new: "New", sprint: "Sprint", in_progress: "In progress", blocked: "Blocked", done: "Done" };

/* ------------------------------------------------------------------ objectives */

function threeAtLeast(list: WeeklyObjective[]): WeeklyObjective[] {
  const o = [...list];
  while (o.length < 3) o.push({ text: "", done: false });
  return o;
}

/** Three outcomes as one row of pills; "Edit" opens the inline editor. */
export function ObjectivesRow({ week }: { week: Week }) {
  const field = useKeptField("week.objectives", week.week_start, objectivesText(week.plan.objectives));
  const [items, setItems] = useState(() => threeAtLeast(JSON.parse(field.value) as WeeklyObjective[]));
  // text that arrived from elsewhere (another window, or kept from before) replaces the rows
  useEffect(() => setItems((now) => (objectivesText(now) === field.value ? now : threeAtLeast(JSON.parse(field.value) as WeeklyObjective[]))), [field.value]);
  const [editing, setEditing] = useState(false);
  const change = (next: WeeklyObjective[]) => {
    setItems(next);
    field.change(objectivesText(next));
  };
  const save = (next: WeeklyObjective[]) => {
    change(next);
    void field.flush();
  };
  const filled = items.map((o, i) => ({ o, i })).filter(({ o }) => o.text.trim());

  if (editing)
    return (
      <section className="card panel wk-obj-edit" aria-label="Weekly objectives">
        <h3>
          <Target size={16} /> Weekly objectives <span className="faint" style={{ fontWeight: 400, fontSize: "0.8929rem" }}>three outcomes that make this week a success</span>
          <button type="button" className="btn sm" style={{ marginLeft: "auto" }} onClick={() => setEditing(false)}>
            Done editing
          </button>
        </h3>
        <div className="objectives">
          {items.map((o, i) => (
            <div key={i} className="objective-row">
              <input
                type="checkbox"
                className="check"
                checked={o.done}
                disabled={!o.text.trim()}
                aria-label={`Objective ${i + 1} done`}
                onChange={() => {
                  const next = items.map((x, j) => (j === i ? { ...x, done: !x.done } : x));
                  save(next);
                }}
              />
              <EmojiPicker
                value={o.emoji}
                label={`Objective ${i + 1} emoji`}
                onChange={(e) => {
                  const next = items.map((x, j) => (j === i ? { ...x, emoji: e } : x));
                  save(next);
                }}
              />
              <input
                className="input"
                value={o.text}
                placeholder={["e.g. Proposal sent to the client", "e.g. Budget draft reviewed", "e.g. Quarterly goals written down"][i]}
                aria-label={`Objective ${i + 1}`}
                onChange={(e) => change(items.map((x, j) => (j === i ? { ...x, text: e.target.value } : x)))}
                onBlur={() => void field.flush()}
                onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
              />
            </div>
          ))}
        </div>
      </section>
    );

  return (
    <div className="wk-objectives" role="group" aria-label="Weekly objectives">
      <Target size={14} aria-hidden className="wk-obj-icon" />
      {filled.length === 0 ? (
        <button type="button" className="link-btn wk-obj-empty" onClick={() => setEditing(true)}>
          Set this week's objectives
        </button>
      ) : (
        <>
          {filled.slice(0, 3).map(({ o, i }) => (
            <span key={i} className={cx("wk-pill", o.done && "done")} title={o.text}>
              <button
                type="button"
                role="checkbox"
                aria-checked={o.done}
                aria-label={`${o.text}: ${o.done ? "done, mark as not done" : "mark as done"}`}
                className="wk-pill-tick"
                onClick={() => {
                  const next = items.map((x, j) => (j === i ? { ...x, done: !x.done } : x));
                  save(next);
                }}
              >
                <StateGlyph state={o.done ? "done" : "planned"} size={15} />
              </button>
              {o.emoji && <span aria-hidden>{o.emoji}</span>}
              <span className="wk-pill-text">{o.text}</span>
            </span>
          ))}
          <button type="button" className="btn sm ghost wk-obj-edit-btn" aria-label="Edit objectives" onClick={() => setEditing(true)}>
            <Pencil /> Edit
          </button>
        </>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ meetings line */

/**
 * A day's meetings as one line ("3 meetings · 2h") that opens into the list. One meeting is shown as itself; a meeting that
 * is on right now stays visible inline. An empty spot on the line adds a meeting.
 */
export function MeetingsLine({ meetings, expandedByDefault, now, onAdd }: { meetings: Meeting[]; expandedByDefault: boolean; now: number; onAdd: () => void }) {
  const [toggled, setToggled] = useState(false);
  const expanded = expandedByDefault !== toggled;
  const [, force] = useState(0);
  useEffect(() => force((n) => n + 1), [now]);
  if (meetings.length === 0) return null;
  const row = (m: Meeting, live = false) => (
    <div key={m.id} className={cx("wd-meeting", m.effective_status === "skipped" && "skipped", live && "live")} title={`${m.title} · ${formatMinutes(m.duration_minutes)}`}>
      {live && <span className="wd-now">Now</span>} {m.all_day ? "All day" : clockTime(m.start_at)} {m.title}
      {m.effective_status !== "skipped" && new Date(m.end_at).getTime() > now && <PrepareButton m={m} />}
      {m.note_id && <MeetingNoteButton m={m} />}
    </div>
  );
  const isLive = (m: Meeting) => !m.all_day && new Date(m.start_at).getTime() <= now && now < new Date(m.end_at).getTime() && m.effective_status !== "skipped";
  const minutes = meetings.filter((m) => m.effective_status !== "skipped").reduce((a, m) => a + m.counted_minutes, 0);
  if (meetings.length === 1)
    return (
      <div className="wd-meetings" onClick={(e) => e.target === e.currentTarget && onAdd()}>
        {row(meetings[0]!, isLive(meetings[0]!))}
      </div>
    );
  const live = meetings.filter(isLive);
  return (
    <div className="wd-meetings">
      <div className="wd-meet-line">
        <button type="button" className="wd-meet-toggle" aria-expanded={expanded} onClick={() => setToggled((t) => !t)}>
          <ChevronRight className={cx(expanded && "open")} /> {meetingsSummary(meetings.length, minutes, formatMinutes)}
          {!expanded && meetings.some((m) => m.note_id && !isLive(m)) && <NotebookPen className="wk-note" aria-label="A meeting here has a note" />}
        </button>
        <span className="wd-meet-empty" onClick={onAdd} title="Add a meeting on this day" aria-hidden />
      </div>
      {expanded ? meetings.map((m) => row(m, isLive(m))) : live.map((m) => row(m, true))}
    </div>
  );
}

/** What is planned on a day against what it can hold: the numbers, and a thin bar that turns orange near full and red over it. */
export function DayLoad({ d, children }: { d: WeekDay; children?: React.ReactNode }) {
  const over = d.planned_minutes > d.capacity_minutes;
  const share = d.capacity_minutes > 0 ? Math.min(1, d.planned_minutes / d.capacity_minutes) : d.planned_minutes > 0 ? 1 : 0;
  return (
    <div className={cx("wk-load", over ? "over" : share >= 0.8 && "high")} title={`Meetings ${formatMinutes(d.time.meeting_minutes)} · planned ${formatMinutes(d.planned_minutes)} · capacity ${formatMinutes(d.capacity_minutes)}`}>
      <span className="wk-load-text">
        <b>
          {formatMinutes(d.planned_minutes)} / {formatMinutes(d.capacity_minutes)}
        </b>
        {children}
      </span>
      <span className="wk-load-bar" aria-hidden>
        <i style={{ width: `${share * 100}%` }} />
      </span>
    </div>
  );
}

export function AddMeetingButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <button type="button" className="btn sm ghost wd-add-meeting" aria-label={label} title={label} onClick={onClick}>
      <Plus /> <span>Meeting</span>
    </button>
  );
}
