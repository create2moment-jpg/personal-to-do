import { Minus, Plus } from "lucide-react";
import { tryUndo } from "../lib/tryUndo";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { sanitizeStep, stepEstimate } from "../lib/estimate";
import { invalidateTasks, queryClient, useSettings } from "../lib/queries";
import type { Task, Week } from "../lib/types";
import { formatMinutes } from "../lib/util";

const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onClick: (e: React.MouseEvent) => e.stopPropagation() };

/** Puts an estimate change into every cached week at once, so the day's capacity bar moves before the save returns. */
function patchWeeks(task: Task, minutes: number | null, fallback: number) {
  const eff = (m: number | null | undefined) => (m ? m : fallback);
  queryClient.setQueriesData<Week>({ queryKey: ["week"] }, (old) => {
    if (!old || !Array.isArray(old.days)) return old;
    return {
      ...old,
      days: old.days.map((d) => {
        const t = d.tasks.find((x) => x.id === task.id);
        if (!t) return d;
        const delta = t.status === "done" ? 0 : eff(minutes) - eff(t.estimate_minutes);
        return { ...d, planned_minutes: d.planned_minutes + delta, tasks: d.tasks.map((x) => (x.id === task.id ? { ...x, estimate_minutes: minutes } : x)) };
      }),
    };
  });
}

/**
 * "+" / "-" on a task's estimate. A click shows the new value and the day's capacity at once; clicks made close together are
 * one save and one Undo toast. `value` is what the card should show (the pending number, or the task's own).
 */
export function useEstimateAdjust(task: Task) {
  const { data: settings } = useSettings();
  const step = sanitizeStep(settings?.estimate_step_minutes);
  const fallback = settings?.default_task_minutes ?? 30;
  const [pending, setPending] = useState<number | null | undefined>(undefined);
  const state = useRef<{ before: number | null; value: number | null; timer?: ReturnType<typeof setTimeout> } | null>(null);
  useEffect(() => setPending(undefined), [task.estimate_minutes]);

  const taskRef = useRef(task);
  taskRef.current = task;
  const flush = useCallback(async (keepalive = false) => {
    const s = state.current;
    if (!s) return;
    clearTimeout(s.timer);
    state.current = null;
    if (s.value === s.before) return;
    try {
      await api.updateTask(task.id, { estimate_minutes: s.value }, keepalive);
      invalidateTasks();
      toast(s.value === null ? "Estimate removed" : `Estimate ${formatMinutes(s.value)}`, {
        description: task.title,
        duration: 5000,
        action: {
          label: "Undo",
          onClick: () => {
            if (taskRef.current.estimate_minutes !== s.value) {
              toast("The estimate changed since, so nothing was undone");
              return;
            }
            patchWeeks(task, s.before, fallback);
            tryUndo(() => api.updateTask(task.id, { estimate_minutes: s.before }).then(() => invalidateTasks()));
          },
        },
      });
    } catch (e) {
      toast.error(errorText(e));
      invalidateTasks();
      setPending(undefined);
    }
  }, [task, fallback]);

  // leaving the card (another week, another view) must not lose a click
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const hide = () => void flushRef.current(true); // a closing tab or a hidden page: send it now
    const vis = () => document.visibilityState === "hidden" && hide();
    window.addEventListener("pagehide", hide);
    document.addEventListener("visibilitychange", vis);
    return () => {
      window.removeEventListener("pagehide", hide);
      document.removeEventListener("visibilitychange", vis);
      void flushRef.current();
    };
  }, []);

  const adjust = (dir: 1 | -1) => {
    const current = state.current ? state.current.value : task.estimate_minutes;
    const next = stepEstimate(current, dir, step);
    if (next === current) return;
    if (!state.current) state.current = { before: task.estimate_minutes, value: next };
    else clearTimeout(state.current.timer);
    patchWeeks(task, next, fallback);
    state.current.value = next;
    setPending(next);
    state.current.timer = setTimeout(() => void flush(), 700);
  };
  return { value: pending === undefined ? task.estimate_minutes : pending, adjust, step };
}

/** The two small buttons beside the estimate chip. Shown on hover and focus (always on touch). */
export function EstimateSteps({ title, adjust, step }: { title: string; adjust: (dir: 1 | -1) => void; step: number }) {
  return (
    <span className="est-steps" role="group" aria-label={`Estimate of ${title}`}>
      <button type="button" className="est-btn" aria-label={`Decrease the estimate of ${title} by ${step} minutes`} title={`Less time (−${step} min). Key: -`} onKeyDown={(e) => e.stopPropagation()} {...stop} onClick={(e) => (e.stopPropagation(), adjust(-1))}>
        <Minus />
      </button>
      <button type="button" className="est-btn" aria-label={`Increase the estimate of ${title} by ${step} minutes`} title={`More time (+${step} min). Key: +`} onKeyDown={(e) => e.stopPropagation()} {...stop} onClick={(e) => (e.stopPropagation(), adjust(1))}>
        <Plus />
      </button>
    </span>
  );
}
