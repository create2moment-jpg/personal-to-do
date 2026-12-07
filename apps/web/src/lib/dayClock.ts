import { useEffect, useState } from "react";
import { isoDay } from "./util";

type Hooks = { addEventListener: (type: string, fn: () => void) => void; removeEventListener: (type: string, fn: () => void) => void };

/**
 * Calls `onChange(newDay, previousDay)` when the calendar day (workspace time zone) changes: checked every
 * 30 s, and at once when a backgrounded tab becomes visible, gets focus or comes back from the back/forward cache
 * (timers are throttled or frozen while a tab sleeps). Returns the unsubscribe function.
 */
export function watchDay(
  onChange: (day: string, previous: string) => void,
  opts: { now?: () => string; doc?: Hooks; win?: Hooks; intervalMs?: number } = {},
): () => void {
  const now = opts.now ?? (() => isoDay());
  const doc = opts.doc ?? (typeof document !== "undefined" ? document : undefined);
  const win = opts.win ?? (typeof window !== "undefined" ? window : undefined);
  let last = now();
  const check = () => {
    const d = now();
    if (d !== last) {
      const prev = last;
      last = d;
      onChange(d, prev);
    }
  };
  const timer = setInterval(check, opts.intervalMs ?? 30_000);
  doc?.addEventListener("visibilitychange", check);
  win?.addEventListener("focus", check);
  win?.addEventListener("pageshow", check);
  return () => {
    clearInterval(timer);
    doc?.removeEventListener("visibilitychange", check);
    win?.removeEventListener("focus", check);
    win?.removeEventListener("pageshow", check);
  };
}

/**
 * Today's date, kept current: re-renders the caller when the day changes. `onNewDay` runs once per change
 * (with the day that just ended) so a view that was showing "today" can move along with it.
 */
export function useCurrentDay(onNewDay?: (day: string, previous: string) => void): string {
  const [day, setDay] = useState(() => isoDay());
  useEffect(() => {
    setDay(isoDay()); // the zone setting may have loaded after the first render
    return watchDay((d, prev) => {
      setDay(d);
      onNewDay?.(d, prev);
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return day;
}
