import { createContext, useContext, type ReactNode } from "react";
import type { Task, TaskStatus, WorkspaceSettings } from "../../lib/types";
import type { useToday } from "../../lib/queries";

type TodayData = NonNullable<ReturnType<typeof useToday>["data"]>;

/** Everything the Today widgets share. TodayView owns the data and the drag and drop; each widget picks what it shows. */
export interface TodayCtx {
  day: string;
  setDay: (d: string) => void;
  isToday: boolean;
  clockDay: string;
  todayIso: string;
  data: TodayData;
  settings?: WorkspaceSettings;
  columns: Record<string, Task[]>;
  backlogTotal: number;
  topLevel: Task[];
  doneCount: number;
  progress: number;
  dayOff: boolean;
  loadPct: number;
  emptyWorkspace: boolean;
  overContainer: string | null;
  activeTask: Task | null;
  card: (t: Task, containerId: string) => ReactNode;
  showReview: boolean;
  setShowReview: (f: (s: boolean) => boolean) => void;
  rolling: boolean;
  setRolling: (v: boolean) => void;
  nextDay: string;
  nextLabel: string;
}

export const TodayContext = createContext<TodayCtx | null>(null);

export function useTodayCtx(): TodayCtx {
  const c = useContext(TodayContext);
  if (!c) throw new Error("Today widgets are drawn inside the Today page");
  return c;
}

export const COLUMNS: TaskStatus[] = ["planned", "in_progress", "blocked", "done"];
export const COLUMN_LABEL: Record<string, string> = { planned: "Planned", in_progress: "In progress", blocked: "Blocked", done: "Done" };
export const COLUMN_EMPTY: Record<string, string> = {
  planned: "Drag work here from the backlog",
  in_progress: "Start something — drag it here",
  blocked: "Nothing waiting. Nice.",
  done: "Finished work lands here",
};

