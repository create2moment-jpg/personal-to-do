import { keepPreviousData, QueryClient, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import { toast } from "sonner";
import { api, type TaskListParams } from "./api";
import { errorText } from "./errors";
import { onLockSignal } from "./lockSignal";
import type { AiStatus, Note, NoteKind, Project, Task, TaskStatus, Today } from "./types";
import { snapshot, undoMoves } from "./bulk";
import { isoDay } from "./util";

export const queryClient = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 15_000, refetchOnWindowFocus: true, retry: 1 },
    mutations: {
      onError: (e) => toast.error(errorText(e)),
    },
  },
});

// A model that is busy (or still loading) can answer the short check too late: ask again until it is there, instead of
// calling it off until the page is opened anew. Not asked again when local AI is turned off.
queryClient.setQueryDefaults(["ai-status"], {
  refetchInterval: (q) => {
    const s = q.state.data as AiStatus | undefined;
    return s?.enabled && !s.reachable ? 5_000 : false;
  },
});

// removing a lock can put a choice back into a property
globalThis.window?.addEventListener("ppos-lock-removed", () => void queryClient.invalidateQueries({ queryKey: ["note-property-defs"] }));

// "From note" and the open points show words of notes: once one is locked (here or in another window) none of them stay.
onLockSignal((s) => {
  if (s.type !== "item-locked" || s.kind !== "note") return;
  for (const k of ["task-notes", "open-points", "note-connections"]) void queryClient.resetQueries({ queryKey: [k] });
  for (const k of [["notes", "table"], ["note-props", s.id]]) void queryClient.resetQueries({ queryKey: k });
  void queryClient.invalidateQueries({ queryKey: ["note-property-defs"] }); // a lock can take a choice out of one
  // anything kept of other screens may hold its words: what is not on screen is forgotten, the rest is read again
  queryClient.removeQueries({ type: "inactive", predicate: (q) => !["lock", "locked-notes", "settings"].includes(String(q.queryKey[0])) });
  for (const k of [["project-page"], ["note", s.id], ["versions", s.id], ["note-graph"], ["person"], ["people-overview"], ["timeline"], ["note-tidy"], ["boards"]]) void queryClient.invalidateQueries({ queryKey: k });
  // the list of notes keeps its rows; the locked one loses its first words at once, not when the list is next read
  const blank = () =>
    queryClient.setQueriesData<{ items: { id: string; preview?: string; locked?: boolean }[] }>({ queryKey: ["notes", "page"] }, (old) =>
      old && { ...old, items: old.items.map((n) => (n.id === s.id ? { ...n, preview: "", locked: true } : n)) },
    );
  blank();
  // a read that began before the lock must not bring them back
  void queryClient.cancelQueries({ queryKey: ["notes"] }).then(() => {
    blank();
    return queryClient.invalidateQueries({ queryKey: ["notes"] });
  });
});

/** What a rename did to the [[links]] to a note, or why they could not follow it (as for a board's name). */
export function sayRenamedLinks(n: { title: string; links_updated?: number; links_why?: string }) {
  if (n.links_why) return void toast.warning(n.links_why === "taken" ? `Another note is called “${n.title}” too` : `“${n.title}” cannot be written in a link`, { id: "note-links-why", description: "Links in other notes keep the old name until you rename this note again." });
  if (!n.links_updated) return;
  toast.dismiss("note-links-why"); // the links have followed after all
  toast.success(`Updated links in ${n.links_updated} note${n.links_updated === 1 ? "" : "s"}`, { description: "Every [[link]] to the old title now points here." });
}

export const keys = {
  today: (day: string) => ["today", day] as const,
  tasks: (params: object) => ["tasks", params] as const,
  task: (id: string) => ["task", id] as const,
  notes: (kind?: NoteKind, tag?: string, starred?: boolean) => ["notes", kind ?? "all", tag ?? "", starred ? "starred" : ""] as const,
  note: (id: string) => ["note", id] as const,
  versions: (id: string) => ["versions", id] as const,
  projects: ["projects"] as const,
  health: ["health"] as const,
};

/** Anything that changes tasks invalidates every task-shaped view. */
export function invalidateTasks(qc: QueryClient = queryClient) {
  for (const k of ["today", "tasks", "task", "task-refs", "task-notes", "open-points", "task-count", "task-rollups", "task-trails", "blocked-ids", "task-deps", "task-dependents", "project-stats", "project-page", "week", "sprint", "sprints", "timeline", "person", "prepare", "mandala", "mandalas"]) void qc.invalidateQueries({ queryKey: [k] });
}

/** Meetings affect capacity, so they refresh day/week views too. */
export function invalidateTime(qc: QueryClient = queryClient) {
  for (const k of ["today", "week", "meetings", "series", "insights", "people", "topics", "timeline", "project-page", "prepare"]) void qc.invalidateQueries({ queryKey: [k] });
}

export const useSettings = () => useQuery({ queryKey: ["settings"], queryFn: api.settings, staleTime: 5 * 60_000 });
/** `keep`: while another week loads, keep showing the one on screen (the page stays mounted, so nothing typed is lost). */
export const useWeek = (day: string, keep = false) => useQuery({ queryKey: ["week", day], queryFn: () => api.week(day), ...(keep ? { placeholderData: keepPreviousData } : {}) });
export const useSprints = () => useQuery({ queryKey: ["sprints"], queryFn: api.sprints });
export const useSprintSummary = (id: string | undefined) =>
  useQuery({ queryKey: ["sprint", id], queryFn: () => api.sprintSummary(id!), enabled: !!id });
export const useMeetings = (start: string, end: string) =>
  useQuery({ queryKey: ["meetings", start, end], queryFn: () => api.meetings(start, end) });
export const useSeries = () => useQuery({ queryKey: ["series"], queryFn: api.meetingSeries });
export const useInsights = (days: number) => useQuery({ queryKey: ["insights", days], queryFn: () => api.insights(days) });
export const usePeople = () => useQuery({ queryKey: ["people"], queryFn: api.people });
export const useTopics = () => useQuery({ queryKey: ["topics"], queryFn: api.topics });

/** `keep`: while another day loads, keep showing the one on screen (the page stays mounted, so nothing typed is lost). */
export const useToday = (day: string, keep = false) => useQuery({ queryKey: keys.today(day), queryFn: () => api.today(day), ...(keep ? { placeholderData: keepPreviousData } : {}) });
/** The day is part of the key: "in 3 days" is worked out again after midnight. */
export const useRenewals = () => useQuery({ queryKey: ["renewals", isoDay()], queryFn: api.renewals, staleTime: 60_000 });
export const useHealth = () => useQuery({ queryKey: keys.health, queryFn: api.health, staleTime: 60_000 });
export const useProjects = () => useQuery({ queryKey: keys.projects, queryFn: api.projects });
/** Active and archived projects (tasks keep their project when it is archived). */
export const useAllProjects = () => useQuery({ queryKey: [...keys.projects, "all"], queryFn: api.allProjects });
/** Id -> project for naming a task's project: an archived one stays named and is marked as such. */
export function useProjectLookup(): Map<string, Project> {
  const { data = [] } = useAllProjects();
  return useMemo(() => new Map(data.map((p) => [p.id, p.status === "archived" ? { ...p, name: `${p.name} (archived)` } : p])), [data]);
}
export const useTask = (id: string) => useQuery({ queryKey: keys.task(id), queryFn: () => api.task(id) });

export function useTasks(params: TaskListParams) {
  return useQuery({ queryKey: keys.tasks(params ?? {}), queryFn: () => api.tasks(params), placeholderData: keepPreviousData });
}

/** True number of tasks matching the filters (the list itself is capped). */
export function useTaskCount(params: TaskListParams) {
  return useQuery({ queryKey: ["task-count", params], queryFn: () => api.taskCount(params), select: (r) => r.total, placeholderData: keepPreviousData });
}

/** What the work below each roadmap item adds up to (server-computed; refreshed with every task change). */
export const useRollups = () => useQuery({ queryKey: ["task-rollups"], queryFn: api.rollups, placeholderData: keepPreviousData });
/** The initiative / epic / story each task sits under (for breadcrumbs and chips). */
export const useTrails = () => useQuery({ queryKey: ["task-trails"], queryFn: api.trails, staleTime: 30_000, placeholderData: keepPreviousData });

/** Ids of open tasks that still wait for an unfinished dependency (for the lock chip). */
export function useBlockedIds(): Set<string> {
  const { data } = useQuery({ queryKey: ["blocked-ids"], queryFn: api.blockedIds, staleTime: 30_000 });
  return new Set(data ?? []);
}

/** Debounced copy of a value, for server-side search boxes. */
export function useDebounced<T>(value: T, ms = 250): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** Complete or reopen a task from any list, with an Undo toast. */
export function useToggleDone() {
  const qc = useQueryClient();
  return (t: Task) => {
    const prev = t.status;
    const next: TaskStatus = prev === "done" ? "planned" : "done";
    api
      .moveTask(t.id, { status: next, scheduled_date: t.scheduled_date ?? undefined })
      .then(() => {
        invalidateTasks(qc);
        if (next === "done")
          toast.success("Completed", {
            description: t.title,
            action: { label: "Undo", onClick: () => undoMoves([snapshot(t)]) },
          });
      })
      .catch((e: Error) => toast.error(e.message));
  };
}

export const useNotes = (kind?: NoteKind, tag?: string, starred?: boolean) =>
  useQuery({ queryKey: keys.notes(kind, tag, starred), queryFn: () => api.notes({ ...(kind ? { kind } : {}), ...(tag ? { tag } : {}), ...(starred ? { starred: true } : {}) }) });

export interface MoveArgs {
  id: string;
  status?: TaskStatus;
  scheduled_date?: string;
  unschedule?: boolean;
  position?: number;
}

/**
 * Optimistic task move: the board updates instantly, the server confirms,
 * and on failure the previous snapshot is restored.
 */
export function useMoveTask(day?: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, ...move }: MoveArgs) => api.moveTask(id, move),
    onMutate: async (args) => {
      if (!day) return undefined;
      await qc.cancelQueries({ queryKey: keys.today(day) });
      const previous = qc.getQueryData<Today>(keys.today(day));
      if (previous) {
        const patch = (t: Task): Task =>
          t.id === args.id
            ? {
                ...t,
                status: args.status ?? t.status,
                position: args.position ?? t.position,
                scheduled_date: args.unschedule ? null : (args.scheduled_date ?? t.scheduled_date),
                completed_at: args.status === "done" ? new Date().toISOString() : args.status ? null : t.completed_at,
              }
            : t;
        const inToday = previous.tasks.some((t) => t.id === args.id);
        let tasks = previous.tasks.map(patch);
        if (!inToday && args.scheduled_date === day) {
          const source = qc
            .getQueriesData<Task[]>({ queryKey: ["tasks"] })
            .flatMap(([, list]) => list ?? [])
            .find((t) => t.id === args.id);
          if (source) tasks = [...tasks, patch(source)];
        }
        if (args.unschedule || (args.scheduled_date && args.scheduled_date !== day)) {
          tasks = tasks.filter((t) => t.id !== args.id);
        }
        qc.setQueryData<Today>(keys.today(day), { ...previous, tasks });
      }
      return { previous };
    },
    onError: (e, _args, ctx) => {
      if (day && ctx?.previous) qc.setQueryData(keys.today(day), ctx.previous);
      toast.error((e as Error).message);
    },
    onSettled: () => invalidateTasks(qc),
  });
}

export function useUpdateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, changes }: { id: string; changes: Partial<Task> }) => api.updateTask(id, changes),
    onSuccess: (task) => {
      qc.setQueryData(keys.task(task.id), task);
      invalidateTasks(qc);
    },
  });
}

export function useCreateTask() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (data: Partial<Task> & { title: string }) => api.createTask(data),
    onSuccess: () => invalidateTasks(qc),
  });
}

export function useUpdateNote(id: string) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (changes: Partial<Note> & { snapshot?: boolean }) => api.updateNote(id, changes),
    onSuccess: (note) => {
      qc.setQueryData(keys.note(id), note);
      void qc.invalidateQueries({ queryKey: ["notes"] });
      void qc.invalidateQueries({ queryKey: keys.versions(id) });
      for (const k of ["note-titles", "note-connections", "note-graph"]) void qc.invalidateQueries({ queryKey: [k] });
      if (note.links_updated) void qc.invalidateQueries({ queryKey: ["note"] }); // open panes show the rewritten links
      sayRenamedLinks(note);
    },
  });
}

/** The version running and what the last look for a new one found; never asks the network. Not an answer on another computer. */
export const useUpdateStatus = (staleTime = 10 * 60_000) => useQuery({ queryKey: ["update-status"], queryFn: api.updateStatus, staleTime, retry: false });
