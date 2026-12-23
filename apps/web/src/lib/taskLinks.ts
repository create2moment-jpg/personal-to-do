import type { TaskRef } from "./types";
import { friendlyDate } from "./util";

/** A line of a note tied to a task (B-120): `[task](#/task/<id>)`. The server's twin is domain/task_links.py. */

export const TASK_LABEL = "task";
export const TASK_HREF = /^#\/task\/([A-Za-z0-9_-]+)$/;
export const taskHref = (id: string) => `#/task/${id}`;

/**
 * What the box of a tied line shows: the task's state. null: the letter in the text counts. That is so for a task
 * removed for good, and for a deleted one once the note was saved after the deletion.
 */
export function boxWanted(ref: TaskRef | undefined, saved: string | undefined): boolean | null {
  if (!ref) return null;
  if (ref.deleted_at && saved && Date.parse(ref.deleted_at) <= Date.parse(saved)) return null;
  return ref.status === "done";
}

/** What the chip says beside "task", and its colour. `gone`: asked, and there is no such task any more. */
export function chipOf(ref: TaskRef | undefined, gone: boolean): { text: string; state: string } {
  if (!ref) return gone ? { text: "deleted", state: "deleted" } : { text: "", state: "unknown" };
  if (ref.deleted_at) return { text: "deleted", state: "deleted" };
  if (ref.status === "done") return { text: "Done", state: "done" };
  const day = ref.scheduled_date ? friendlyDate(ref.scheduled_date) : "";
  const word = ref.status === "in_progress" ? "In progress" : ref.status === "blocked" ? "Waiting" : "";
  return { text: [word, day].filter(Boolean).join(", "), state: ref.status };
}
