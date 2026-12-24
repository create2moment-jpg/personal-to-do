import { startTransition, useEffect, useState } from "react";
import { flushSync } from "react-dom";

/** How many rows of a long list are drawn with the page. */
export const FIRST_ROWS = 20;
/** A tab in the background draws no frame: the rest comes anyway, after this long. */
const AT_THE_LATEST_MS = 200;

/**
 * The first rows of a long list with the page, the rest just after it is on the screen, so that years of data do not
 * hold the page back. Only what is drawn is cut short, for that one moment: counts, actions on all and keyboard order
 * use the whole list. Printing draws the rest at once.
 */
export function useFirstThen<T>(rows: T[]): T[] {
  const [all, setAll] = useState(false);
  const any = rows.length > 0;
  useEffect(() => {
    if (all || !any) return;
    const show = () => startTransition(() => setAll(true)); // may be interrupted by a click or a key
    let next: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => (next = setTimeout(show, 0))); // after the first rows are on the screen
    const latest = setTimeout(show, AT_THE_LATEST_MS);
    const print = () => flushSync(() => setAll(true));
    window.addEventListener("beforeprint", print);
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(next);
      clearTimeout(latest);
      window.removeEventListener("beforeprint", print);
    };
  }, [all, any]);
  return all || rows.length <= FIRST_ROWS ? rows : rows.slice(0, FIRST_ROWS);
}
