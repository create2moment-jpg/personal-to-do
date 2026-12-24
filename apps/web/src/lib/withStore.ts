/** "With…" (B-180): the one question "who is this task with?", asked from any card. */
import { useSyncExternalStore } from "react";
import type { Task } from "./types";

let asked: Task | null = null;
const listeners = new Set<() => void>();
const set = (task: Task | null) => {
  asked = task;
  listeners.forEach((l) => l());
};
export const askWith = (task: Task) => set(task);
export const closeWith = () => set(null);
export const useAskedWith = (): Task | null =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => asked,
    () => asked,
  );

/** Who a task is with, by name; undefined while it is with nobody. */
export const withName = (task: Pick<Task, "with_person_id">, people: { id: string; name: string }[]): string | undefined =>
  task.with_person_id ? people.find((p) => p.id === task.with_person_id)?.name : undefined;
