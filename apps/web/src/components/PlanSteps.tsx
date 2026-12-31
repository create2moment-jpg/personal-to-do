import { useQuery } from "@tanstack/react-query";
import { CalendarPlus } from "lucide-react";
import { useMemo, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { planSteps } from "../lib/goalSteps";
import { useSettings } from "../lib/queries";
import { undoEach } from "../lib/tryUndo";
import type { Goal, Task } from "../lib/types";
import { friendlyDate, isoDay } from "../lib/util";
import { Dialog } from "./primitives";
import { SavingFields, useSaving } from "./saving";

/** Offers the next open tasks of a goal for the coming days. Only what is ticked gets a day, and only on "Plan". */
export function PlanSteps({ goal, aWeek, until, onClose, onPlanned }: { goal: Goal; aWeek: number; until: string; onClose: () => void; onPlanned: () => void }) {
  const [today] = useState(isoDay);
  const { data: settings } = useSettings();
  const { data: tasks, error } = useQuery({ queryKey: ["goals", "tasks", goal.id, "plan"], queryFn: () => api.goalTasks(goal.id), gcTime: 0, refetchOnWindowFocus: false });
  const plan = useMemo(() => tasks && planSteps(tasks, aWeek, today, until, settings?.workdays ?? [0, 1, 2, 3, 4]), [tasks, aWeek, today, until, settings?.workdays]);
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [days, setDays] = useState<Record<string, string>>({});
  const { saving, run } = useSaving();
  const rows = (plan?.tasks ?? []).map((task, i) => ({ task, on: picked[task.id] ?? i < plan!.suggested, day: days[task.id] || plan!.days[i]! }));
  const chosen = rows.filter((r) => r.on);

  const save = () =>
    run(async () => {
      const done: Task[] = [];
      let failed: unknown;
      for (const { task, day } of chosen) {
        try {
          await api.moveTask(task.id, { scheduled_date: day });
          done.push(task);
        } catch (e) {
          failed ??= e;
        }
      }
      onPlanned();
      if (failed) toast.error(`${chosen.length - done.length} not planned: ${errorText(failed)}`);
      if (done.length)
        toast.success(`${done.length} ${done.length === 1 ? "task" : "tasks"} planned`, {
          description: goal.title,
          action: {
            label: "Undo",
            onClick: () => undoEach(done, (t) => api.moveTask(t.id, t.scheduled_date ? { scheduled_date: t.scheduled_date } : { unschedule: true }), onPlanned, (n) => `${n} not put back`),
          },
        });
      onClose();
    });

  return (
    <Dialog open onClose={onClose} label="Plan next steps" width={560}>
      <form
        className="log-call plan-steps"
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen.length) void save();
        }}
      >
        <SavingFields saving={saving}>
          <div className="lc-head">
            <CalendarPlus size={18} />
            <h3>Plan next steps</h3>
          </div>
          <p className="faint">
            {goal.title}: {aWeek} in the next seven days {aWeek === 1 ? "keeps" : "keep"} you on course.{plan && plan.planned > 0 && ` ${plan.planned} ${plan.planned === 1 ? "has" : "have"} a day already.`}
          </p>
          {error && <p role="alert">{errorText(error)}</p>}
          {plan && rows.length === 0 && <p>No open task is waiting for a day. Add the next one on the goal itself.</p>}
          <ul>
            {rows.map(({ task, on, day }) => (
              <li key={task.id}>
                <label>
                  <input type="checkbox" checked={on} onChange={(e) => setPicked({ ...picked, [task.id]: e.target.checked })} />
                  <span>
                    {task.title}
                    {task.scheduled_date && <small className="faint"> was planned for {friendlyDate(task.scheduled_date, today)}</small>}
                  </span>
                </label>
                <input type="date" className="input" value={day} min={today} disabled={!on} aria-label={`Day for ${task.title}`} onChange={(e) => setDays({ ...days, [task.id]: e.target.value })} />
              </li>
            ))}
          </ul>
          <div className="lc-foot">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="submit" className="btn primary" disabled={!chosen.length}>
              {saving ? "Planning…" : chosen.length ? `Plan ${chosen.length}` : "Plan"}
            </button>
          </div>
        </SavingFields>
      </form>
    </Dialog>
  );
}
