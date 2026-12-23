import { toast } from "sonner";
import { api } from "./api";
import { invalidateTasks, invalidateTime, queryClient } from "./queries";
import type { Task } from "./types";
import type { ViewId } from "./ui-store";
import { isoDay, relativeDay } from "./util";
import { errorText } from "./errors";
import { errorStatus } from "./fieldSaver";
import { randomId } from "./noteSaver";

export interface AddDefaults {
  /** Day to plan the task on when the text names none (the column or day it was typed into). */
  scheduled_date?: string;
  /** Project to file it under when the text names none. */
  project_id?: string | null;
}

/** The first try had arrived, and what it made was deleted since: nothing is made anew unless that is wanted. */
export function deletedSince(e: unknown, text: string, addAgain: () => unknown): boolean {
  if (errorStatus(e) !== 410) return false;
  toast.info(`“${text}” was added before, and deleted since`, { duration: 15_000, closeButton: true, action: { label: "Add it again", onClick: () => void addAgain() } });
  return true;
}

/**
 * The inline "Add" rows speak the same language as quick capture (#tag, !1, ~20m, @tomorrow,
 * +project …): the text goes through the capture parser, and the row's own day or project only
 * fills what the text left out. All in one request: it is saved whole or not at all.
 */
/** null: nothing was saved. "elsewhere": dealt with, but there is no task to show (it is a meeting or a note, or was deleted since). */
/** `key`: the same one for every try of one text, so a try whose answer was lost does not make a second task. */
export async function quickAdd(text: string, defaults: AddDefaults = {}, key?: string): Promise<Task | "elsewhere" | null> {
  try {
    const r = await api.capture(text, {
      ...(defaults.scheduled_date ? { scheduled_date: defaults.scheduled_date } : {}),
      ...(defaults.project_id ? { project_id: defaults.project_id } : {}),
      ...(key ? { client_key: key } : {}),
    });
    r.warnings.forEach((w) => toast.warning(w));
    const task = r.task;
    if (!task) {
      invalidateTasks();
      invalidateTime();
      void queryClient.invalidateQueries({ queryKey: ["notes"] });
      toast.success(r.meeting || r.series ? "Meeting added" : "Saved", { description: "That wasn't a task, so it went where quick capture would put it." });
      return "elsewhere";
    }
    invalidateTasks();
    return task;
  } catch (e) {
    if (deletedSince(e, text, () => quickAdd(text, defaults, randomId()))) return "elsewhere";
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
