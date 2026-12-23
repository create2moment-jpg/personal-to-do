import { toast } from "sonner";
import { api } from "./api";
import { invalidateTasks } from "./queries";
import { errorText } from "./errors";
import type { Task, TaskStatus } from "./types";
import { undoEach } from "./tryUndo";
import { friendlyDate } from "./util";

/** What a bulk action needs to remember to be undone. */
export interface TaskSnapshot {
  id: string;
  status: TaskStatus;
  scheduled_date: string | null;
  timebox_start: string | null;
  /** Its place in the day, so Undo puts it back where it stood (not at the end). */
  position?: number;
  /** Only present when the action also changes the deadline (⌘K "due"): restored too. */
  due_date?: string | null;
}

export const snapshot = (t: Task): TaskSnapshot => ({ id: t.id, status: t.status, scheduled_date: t.scheduled_date, timebox_start: t.timebox_start ?? null, position: t.position });
export const snapshotWithDue = (t: Task): TaskSnapshot => ({ ...snapshot(t), due_date: t.due_date ?? null });

/** Put tasks back as they were: state, day, start time (and the deadline, when the snapshot has it). Resolves with how many could not be restored. */
export async function restoreSnapshots(items: TaskSnapshot[]): Promise<number> {
  const results = await Promise.allSettled(items.map(restoreOne));
  invalidateTasks();
  return results.filter((r) => r.status === "rejected").length;
}

async function restoreOne(s: TaskSnapshot): Promise<void> {
  if ("due_date" in s) {
    // deadline, state, day and start time in one request (⌘K "due": never half-restored)
    await api.updateTask(s.id, { due_date: s.due_date ?? null, status: s.status, ...(s.position !== undefined ? { position: s.position } : {}), ...(s.scheduled_date ? { scheduled_date: s.scheduled_date, timebox_start: s.timebox_start } : { unschedule: true }) });
    return;
  }
  if (s.scheduled_date) await api.moveTask(s.id, { status: s.status, scheduled_date: s.scheduled_date, ...(s.position !== undefined ? { position: s.position } : {}) });
  else await api.moveTask(s.id, { status: s.status, unschedule: true, ...(s.position !== undefined ? { position: s.position } : {}) });
  if (s.timebox_start && s.scheduled_date) await api.timebox(s.id, s.scheduled_date, s.timebox_start);
}

/** The Undo of one or more moves: what could not be put back is said, and can be tried again. */
export const undoMoves = (items: TaskSnapshot[]): void =>
  undoEach(items, restoreOne, () => invalidateTasks(), (bad) => (items.length === 1 ? "Could not put it back" : `${bad} task${bad === 1 ? "" : "s"} could not be put back`));

/** Toast with Undo after one task changed state or day (a drop, a keyboard move): puts it back as it was. */
export function announceMove(before: Task, message: string, description: string | undefined = before.title): void {
  toast.success(message, {
    description,
    action: {
      label: "Undo",
      onClick: () => undoMoves([snapshot(before)]),
    },
  });
}

/**
 * Run a bulk move, report partial failures, and offer Undo for what did move.
 * `move` performs the action for one task.
 */
export async function bulkMove(tasks: Task[], move: (t: Task) => Promise<unknown>, doneMessage: (moved: number) => string): Promise<void> {
  if (tasks.length === 0) return;
  const results = await Promise.allSettled(tasks.map(move));
  const moved = tasks.filter((_, i) => results[i]!.status === "fulfilled");
  const failed = tasks.length - moved.length;
  invalidateTasks();
  if (failed > 0) {
    const first = results.find((r): r is PromiseRejectedResult => r.status === "rejected");
    toast.error(`${failed} of ${tasks.length} task${tasks.length === 1 ? "" : "s"} could not be moved`, { description: first ? (first.reason as Error).message : undefined });
  }
  if (moved.length === 0) return;
  const before = moved.map(snapshot);
  toast.success(doneMessage(moved.length), {
    action: {
      label: "Undo",
      onClick: () => undoMoves(before),
    },
  });
}

/** The "Plan for…" menu on a card outside the Week/Today boards: plan it for ``day``, with an Undo. */
export async function planTaskFor(t: Task, day: string): Promise<void> {
  try {
    await api.moveTask(t.id, { scheduled_date: day });
    invalidateTasks();
    announceMove(t, `Planned for ${friendlyDate(day)}`);
  } catch (e) {
    toast.error(errorText(e));
  }
}
