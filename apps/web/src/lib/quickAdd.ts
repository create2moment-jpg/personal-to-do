import { toast } from "sonner";
import { api } from "./api";
import { invalidateTasks, invalidateTime, queryClient } from "./queries";
import type { Task } from "./types";
import type { ViewId } from "./ui-store";
import { isoDay, relativeDay } from "./util";
import { errorText } from "./errors";

export interface AddDefaults {
  /** Day to plan the task on when the text names none (the column or day it was typed into). */
  scheduled_date?: string;
  /** Project to file it under when the text names none. */
  project_id?: string | null;
}

/**
 * The inline "Add" rows speak the same language as quick capture (#tag, !1, ~20m, @tomorrow,
 * +project …): the text goes through the capture parser, and the row's own day or project only
 * fills what the text left out.
 */
/** null: nothing was saved. "elsewhere": saved, but not as a task (a meeting, a note). */
export async function quickAdd(text: string, defaults: AddDefaults = {}): Promise<Task | "elsewhere" | null> {
  try {
    const r = await api.capture(text);
    r.warnings.forEach((w) => toast.warning(w));
    let task = r.task;
    if (!task) {
      invalidateTasks();
      invalidateTime();
      void queryClient.invalidateQueries({ queryKey: ["notes"] });
      toast.success(r.meeting || r.series ? "Meeting added" : "Saved", { description: "That wasn't a task, so it went where quick capture would put it." });
      return "elsewhere";
    }
    if (defaults.scheduled_date && !task.scheduled_date) task = await api.moveTask(task.id, { scheduled_date: defaults.scheduled_date });
    if (defaults.project_id && !task.project_id) task = await api.updateTask(task.id, { project_id: defaults.project_id });
    invalidateTasks();
    return task;
  } catch (e) {
    toast.error(errorText(e));
    return null;
  }
}

/**
 * Where an added task ended up, when that is not the list it was typed into (an add row on the
 * backlog whose text said "@tomorrow", a day column whose text named another day): the row would
 * otherwise clear and the task seem to vanish.
 */
export function whereItWent(task: Task, defaults: AddDefaults): { label: string; view: ViewId } | null {
  const day = task.scheduled_date;
  if (!day || day === defaults.scheduled_date) return null;
  return { label: `Added to ${relativeDay(day)}`, view: day === isoDay() ? "today" : "upcoming" };
}
