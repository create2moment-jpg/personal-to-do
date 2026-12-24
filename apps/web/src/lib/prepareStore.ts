/** The preparation sheet (B-180): opened from a meeting, a person or Ctrl+K; one at a time. */
import { useSyncExternalStore } from "react";

export type PrepareOf = { meetingId: string } | { personId: string };

let asked: PrepareOf | null = null;
const listeners = new Set<() => void>();
const set = (of: PrepareOf | null) => {
  asked = of;
  listeners.forEach((l) => l());
};
export const openPrepare = (of: PrepareOf) => set(of);
export const closePrepare = () => set(null);
export const usePreparing = (): PrepareOf | null =>
  useSyncExternalStore(
    (l) => (listeners.add(l), () => void listeners.delete(l)),
    () => asked,
    () => asked,
  );
