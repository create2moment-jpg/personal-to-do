/**
 * Activity by week (B-179): the last twelve weeks of a project as small bars, a click on a week lists what happened,
 * and both can be copied as text. It is read from what is recorded; nothing is worked out beyond counting it.
 */
import { useQuery } from "@tanstack/react-query";
import { CheckSquare, Copy, LayoutDashboard, Lock, NotebookPen, Timer, Users } from "lucide-react";
import { type ReactNode, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { activityText, boardsSince, dayName, loggedTotal, weekName, weekText } from "../../lib/projectActivity";
import type { ProjectPage, ProjectWeek } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { cx, formatMinutes } from "../../lib/util";
import { EditMeetingDialog } from "../MeetingDialogs";

type Count = ProjectPage["weeks"][number];

const shortTime = (m: number) => (m >= 60 ? `${Math.round(m / 6) / 10}h` : m ? `${m}m` : "0");
const ROWS: { key: "tasks" | "files" | "meetings" | "logged_minutes"; label: string; format: (v: number) => string }[] = [
  { key: "tasks", label: "Tasks done", format: String },
  { key: "files", label: "Notes and boards", format: String },
  { key: "meetings", label: "Meetings", format: String },
  { key: "logged_minutes", label: "Time logged", format: shortTime },
];

export const hasActivity = (weeks: Count[]) => weeks.some((w) => ROWS.some((r) => w[r.key] > 0));

/** The words arrive after the click: handed over as a promise, so the clipboard still takes them. */
async function copy(words: Promise<string>): Promise<void> {
  try {
    if (typeof ClipboardItem === "undefined") await navigator.clipboard.writeText(await words);
    else await navigator.clipboard.write([new ClipboardItem({ "text/plain": words.then((t) => new Blob([t], { type: "text/plain" })) })]);
    toast.success("Copied");
  } catch (e) {
    toast.error(`Could not copy: ${errorText(e)}`);
  }
}

export function Activity({ page }: { page: ProjectPage }) {
  const id = page.project.id;
  const [chosen, setChosen] = useState<string | null>(null);
  const weeks = page.weeks;
  if (!hasActivity(weeks)) return null;
  const label = (i: number) => {
    const d = new Date(`${weeks[i]!.week}T12:00:00Z`);
    const month = d.toLocaleDateString(undefined, { month: "short", timeZone: "UTC" });
    const first = i === 0 || weeks[i - 1]!.week.slice(0, 7) !== weeks[i]!.week.slice(0, 7);
    return (
      <>
        <span aria-hidden>{d.getUTCDate()}</span>
        <small aria-hidden>{first ? month : " "}</small>
        <span className="sr-only">{weekName(weeks[i]!.week)}</span>
      </>
    );
  };
  return (
    <section className="card pp-card pp-activity" aria-label="Activity by week">
      <header>
        <h2>Activity by week</h2>
        <button type="button" className="btn sm ghost pp-copy" onClick={() => void copy(api.projectActivity(id).then((a) => activityText(page.project.name, a)))}>
          <Copy /> Copy all twelve weeks
        </button>
      </header>
      <div className="pp-weeks" role="table" aria-label="The last twelve weeks">
        <div className="pp-week-row head" role="row">
          <span role="columnheader">
            <span className="sr-only">Week</span>
          </span>
          {weeks.map((w, i) => (
            <span key={w.week} role="columnheader">
              <button type="button" className={cx("pp-week", chosen === w.week && "on")} aria-pressed={chosen === w.week} onClick={() => setChosen(chosen === w.week ? null : w.week)}>
                {label(i)}
              </button>
            </span>
          ))}
        </div>
        {ROWS.map((row) => {
          const max = Math.max(1, ...weeks.map((w) => w[row.key]));
          return (
            <div key={row.key} className="pp-week-row" role="row">
              <span role="rowheader">{row.label}</span>
              {weeks.map((w) => (
                <span key={w.week} role="cell" className={cx("pp-bar", chosen === w.week && "on", !w[row.key] && "none")} onClick={() => setChosen(chosen === w.week ? null : w.week)}>
                  <span className="pp-bar-room" aria-hidden>
                    <i style={{ height: `${(w[row.key] / max) * 100}%` }} />
                  </span>
                  <span className="pp-bar-value">{row.format(w[row.key])}</span>
                </span>
              ))}
            </div>
          );
        })}
      </div>
      <p className="pp-recorded faint">
        Pick a week to see what happened. A note or board counts in each week it was made or changed; meetings are those not marked skipped; time is what was entered as spent on a task, counted when it was entered, and a later correction downwards comes off the latest entries (the focus timer is not saved).
        {page.boards_from && ` ${boardsSince(page.boards_from)}`}
      </p>
      {chosen && <Opened id={id} week={chosen} />}
    </section>
  );
}

function Opened({ id, week }: { id: string; week: string }) {
  const ui = useUi();
  const [editing, setEditing] = useState<string | null>(null);
  const q = useQuery({ queryKey: ["project-page", id, "week", week], queryFn: () => api.projectActivity(id, week), staleTime: 0 });
  const found: ProjectWeek | undefined = q.data?.weeks[0];
  return (
    <div className="pp-opened" role="region" aria-label={weekName(week)}>
      <header>
        <h3>{weekName(week)}</h3>
        {found && (
          <button type="button" className="btn sm" onClick={() => void copy(Promise.resolve(weekText(found)))}>
            <Copy /> Copy as text
          </button>
        )}
      </header>
      {q.isError && <p className="faint">The week could not be read: {errorText(q.error)}</p>}
      {found && !found.tasks.length && !found.files.length && !found.meetings.length && !found.logged.length && <p className="faint">Nothing recorded in this week.</p>}
      {found && (
        <div className="pp-opened-lists">
          <List title="Tasks done" count={found.tasks.length}>
            {found.tasks.map((t) => (
              <Line key={t.id} icon={<CheckSquare />} title={t.title} sub={dayName(t.at)} onClick={() => ui.openTask(t.id)} />
            ))}
          </List>
          <List title="Notes and boards worked on" count={found.files.length}>
            {found.files.map((f) => (
              <Line
                key={f.id}
                icon={f.locked ? <Lock aria-label="Locked" /> : f.kind === "note" ? <NotebookPen /> : <LayoutDashboard />}
                title={f.title || "Untitled"}
                sub={f.kind === "note" ? "Note" : "Board"}
                onClick={() => ui.navigate(f.kind === "note" ? "notes" : "boards", f.id)}
              />
            ))}
          </List>
          <List title="Meetings held" count={found.meetings.length}>
            {found.meetings.map((m) => (
              <Line key={m.id} icon={<Users />} title={m.title} sub={[dayName(m.start_at), m.minutes ? formatMinutes(m.minutes) : null, m.people.join(", ")].filter(Boolean).join(" · ")} onClick={() => setEditing(m.id)} />
            ))}
          </List>
          <List title="Time logged on tasks" count={formatMinutes(loggedTotal(found))} hidden={!found.logged.length}>
            {found.logged.map((t) => (
              <Line key={t.id} icon={<Timer />} title={t.title} sub={formatMinutes(t.minutes)} onClick={() => ui.openTask(t.id)} />
            ))}
          </List>
        </div>
      )}
      <EditMeetingDialog id={editing ?? ""} open={!!editing} onClose={() => setEditing(null)} />
    </div>
  );
}

function List({ title, count, hidden, children }: { title: string; count: number | string; hidden?: boolean; children: ReactNode }) {
  if (hidden ?? count === 0) return null;
  return (
    <div className="pp-group" role="group" aria-label={title}>
      <h4>
        {title} <span className="faint">{count}</span>
      </h4>
      <ul className="pp-rows">{children}</ul>
    </div>
  );
}

function Line({ icon, title, sub, onClick }: { icon: ReactNode; title: string; sub: string; onClick: () => void }) {
  return (
    <li>
      <button type="button" className="pp-row" onClick={onClick}>
        <span className="pp-row-icon">{icon}</span>
        <span className="pp-row-title">{title}</span>
        <span className="pp-row-sub">{sub}</span>
      </button>
    </li>
  );
}
