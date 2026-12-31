import type { Task } from "./types";
import { addDays, nextWorkday } from "./util";

export interface StepPlan {
  /** Open tasks that have a day in the coming seven days already. */
  planned: number;
  /** Open tasks without a day, or left behind on an earlier one; the ones left behind first. */
  tasks: Task[];
  /** How many of them are ticked at first. */
  suggested: number;
  /** A day for each of them. */
  days: string[];
}

/** What to offer for the coming seven days so that a goal keeps its pace. Nothing is planned by this. */
export function planSteps(tasks: Task[], aWeek: number, today: string, until: string, workdays: number[]): StepPlan {
  const last = addDays(today, 6);
  const open = tasks.filter((t) => t.status !== "done");
  const planned = open.filter((t) => t.scheduled_date && t.scheduled_date >= today && t.scheduled_date <= last).length;
  const late = open.filter((t) => t.scheduled_date && t.scheduled_date < today).sort((a, b) => a.scheduled_date!.localeCompare(b.scheduled_date!));
  const free = [...late, ...open.filter((t) => !t.scheduled_date)].filter((t) => t.status !== "blocked");
  const end = until < last ? until : last;
  const days: string[] = [];
  for (let d = nextWorkday(addDays(today, -1), workdays); d <= end && d > (days.at(-1) ?? ""); d = nextWorkday(d, workdays)) days.push(d);
  if (!days.length) days.push(today);
  const suggested = Math.min(free.length, Math.max(0, aWeek - planned));
  // spread over the days instead of filling the first ones
  const step = suggested && suggested < days.length ? days.length / suggested : 1;
  return { planned, tasks: free, suggested, days: free.map((_, i) => days[Math.floor(i * step) % days.length]!) };
}
