/** A project's weeks as words (B-179): what "Copy as text" puts on the clipboard. Only what is recorded. */
import type { ProjectActivity, ProjectWeek } from "./types";
import { formatMinutes, isoDay } from "./util";

const date = (day: string, options: Intl.DateTimeFormatOptions) => new Date(`${day}T12:00:00Z`).toLocaleDateString(undefined, { ...options, timeZone: "UTC" });
export const weekName = (monday: string) => `Week of ${date(monday, { day: "numeric", month: "long", year: "numeric" })}`;
export const dayName = (moment: string) => date(isoDay(new Date(moment)), { weekday: "short", day: "numeric", month: "short" });

export const loggedTotal = (week: ProjectWeek) => week.logged.reduce((sum, t) => sum + t.minutes, 0);

function section(title: string, lines: string[]): string {
  return lines.length ? `${title}\n${lines.map((l) => `- ${l}`).join("\n")}\n` : "";
}

export function weekText(week: ProjectWeek): string {
  const body = [
    section(`Tasks done (${week.tasks.length})`, week.tasks.map((t) => t.title)),
    section(`Notes and boards worked on (${week.files.length})`, week.files.map((f) => `${f.title || "Untitled"} (${f.kind}${f.locked ? ", locked" : ""})`)),
    section(
      `Meetings held (${week.meetings.length})`,
      week.meetings.map((m) => `${dayName(m.start_at)}: ${m.title}${m.minutes ? ` (${formatMinutes(m.minutes)})` : ""}${m.people.length ? ` with ${m.people.join(", ")}` : ""}`),
    ),
    section(`Time logged on tasks (${formatMinutes(loggedTotal(week))})`, week.logged.map((t) => `${t.title}: ${formatMinutes(t.minutes)}`)),
  ].filter(Boolean);
  return `${weekName(week.week)}\n\n${body.length ? body.join("\n") : "Nothing recorded.\n"}`;
}

export function boardsSince(boardsFrom: string): string {
  return `Changes to boards are recorded since ${date(boardsFrom, { day: "numeric", month: "long", year: "numeric" })}. Before that a board counts only in the week it was made and the week it was last changed.`;
}

/** The newest week first. */
export function activityText(project: string, activity: ProjectActivity): string {
  const note = activity.boards_from ? `\n${boardsSince(activity.boards_from)}\n` : "";
  return `${project}\n\n${[...activity.weeks].reverse().map(weekText).join("\n")}${note}`;
}
