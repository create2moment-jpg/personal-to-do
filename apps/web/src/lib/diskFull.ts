import { useSyncExternalStore } from "react";
import { toast } from "sonner";

/**
 * The disk with the data is full: the server answers 507 to what it cannot do. One banner says so (ConnectionBanner);
 * the errors of the single actions stay away. What was typed is kept and sent again, as when the server is stopped.
 */
export interface DiskFull {
  message: string;
  help: string;
}

let now: DiskFull | null = null;
let refusedAt = -Infinity;
const listeners = new Set<() => void>();

/** null: there is room again. */
export function setDiskFull(next: DiskFull | null): void {
  if (now?.message === next?.message && now?.help === next?.help) return;
  now = next;
  listeners.forEach((l) => l());
}

export const useDiskFull = (): DiskFull | null =>
  useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => now,
  );

/** Every answer of the server comes by here. */
export function lookForDiskFull(res: Response): void {
  if (res.status !== 507) return;
  refusedAt = Date.now();
  void res
    .clone()
    .json()
    .then((d: { detail?: string; help?: string }) => d.detail && setDiskFull({ message: d.detail, help: d.help ?? "" }))
    .catch(() => undefined);
}

const SAME_ACTION_MS = 1500;

/**
 * An error message right after a 507 says once more what the banner says. One with a button stays: it holds a text that
 * is nowhere else ("Try again").
 */
export function quietWhileFull(t: typeof toast): void {
  const show = t.error;
  t.error = (message, options) => {
    if (Date.now() - refusedAt > SAME_ACTION_MS || options?.action) return show(message, options);
    if (options?.id !== undefined) t.dismiss(options.id); // it was about to replace "Saving…"
    return options?.id ?? "";
  };
}
