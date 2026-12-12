import { useCallback, useEffect, useRef, useState } from "react";

/** A panel that slides in over the page when the pointer reaches its screen edge ("Show on hover"). */
export const OPEN_DELAY_MS = 120; // short, so a pointer passing the edge by accident does not open it
export const CLOSE_DELAY_MS = 300; // long enough to forgive a pointer that slips off the panel

export interface EdgeReveal {
  open: boolean;
  /** The pointer is at the edge or on the panel: open after the delay (or now). */
  enter: (immediate?: boolean) => void;
  /** The pointer left: close after the delay, unless it is back on the panel or the keyboard is inside. */
  leave: () => void;
  show: () => void;
  hide: () => void;
  toggle: () => void;
}

/** `keepOpen` is asked when the close timer fires: true while the pointer is on the panel or keyboard focus is inside it. */
export function useEdgeReveal(enabled: boolean, keepOpen: () => boolean): EdgeReveal {
  const [open, setOpen] = useState(false);
  const timers = useRef<{ open?: number; close?: number }>({});
  const keep = useRef(keepOpen);
  keep.current = keepOpen;
  const clear = useCallback(() => {
    window.clearTimeout(timers.current.open);
    window.clearTimeout(timers.current.close);
    timers.current = {};
  }, []);
  useEffect(() => {
    if (!enabled) {
      clear();
      setOpen(false);
    }
    return clear;
  }, [enabled, clear]);

  const show = useCallback(() => {
    clear();
    setOpen(true);
  }, [clear]);
  const hide = useCallback(() => {
    clear();
    setOpen(false);
  }, [clear]);
  const enter = useCallback(
    (immediate?: boolean) => {
      window.clearTimeout(timers.current.close);
      timers.current.close = undefined;
      if (immediate) return show();
      if (timers.current.open === undefined) {
        timers.current.open = window.setTimeout(() => {
          timers.current.open = undefined;
          setOpen(true);
        }, OPEN_DELAY_MS);
      }
    },
    [show],
  );
  const leave = useCallback(() => {
    window.clearTimeout(timers.current.open);
    timers.current.open = undefined;
    if (timers.current.close === undefined) {
      timers.current.close = window.setTimeout(() => {
        timers.current.close = undefined;
        if (keep.current()) return;
        setOpen(false);
      }, CLOSE_DELAY_MS);
    }
  }, []);
  const toggle = useCallback(() => {
    clear();
    setOpen((o) => !o);
  }, [clear]);
  return { open: enabled && open, enter, leave, show, hide, toggle };
}

/** True while the pointer is over `selector`'s element, or the keyboard (focus-visible) is inside it. */
export function panelHeld(selector: string): boolean {
  const el = document.querySelector(selector);
  if (!el) return false;
  try {
    return el.matches(":hover") || !!el.querySelector(":focus-visible");
  } catch {
    return el.matches(":hover");
  }
}
