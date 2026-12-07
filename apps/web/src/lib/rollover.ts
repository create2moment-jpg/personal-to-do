import { toast } from "sonner";
import { api, type RollOverUndoItem } from "./api";
import { errorText } from "./errors";
import { invalidateTasks } from "./queries";

export const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/**
 * Undo a roll-over on the server: it puts back only what is still as the roll-over left it, says so
 * when something changed since, and confirms when everything went back.
 */
export function undoRollOver(items: RollOverUndoItem[]): void {
  void api.undoRollOverWeek(items).then(
    (u) => {
      invalidateTasks();
      if (u.skipped)
        toast.warning(`${plural(u.skipped, "task", "tasks")} changed since, left as ${u.skipped === 1 ? "it is" : "they are"}`, {
          description: u.restored ? `${plural(u.restored, "task", "tasks")} put back.` : undefined,
        });
      else toast.success(u.restored ? `Put back ${plural(u.restored, "task", "tasks")}` : "Nothing to put back");
    },
    (e) => toast.error(errorText(e)),
  );
}
