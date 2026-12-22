import { useEffect, useState } from "react";

/** How many rows of a notes list are asked for at a time. */
export const NOTE_PAGE = 100;

/** A value that follows `value` after it has stopped changing for `ms` (the filter box asks the server once typing pauses). */
export function useSettled<T>(value: T, ms = 250): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return settled;
}
