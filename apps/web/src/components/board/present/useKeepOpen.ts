import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useRef } from "react";
import { api } from "../../../lib/api";

/** At most this often does what a person does while presenting reach the server. */
const EVERY_MS = 10_000;
/** A mouse that moved less than this was not moved by hand. */
const MOVED = 4;

/** While a locked board is presented, what a person does (a key, a click, the mouse moved by hand) counts as use, so the idle
 *  time does not end the talk. Nothing here runs on a timer: without a person the lock closes as always. It never opens a
 *  closed lock. */
export function useKeepOpen(locked: boolean) {
  const qc = useQueryClient();
  const last = useRef(0);
  const at = useRef<{ x: number; y: number } | null>(null);
  const on = useRef(locked);
  on.current = locked;
  /** "Keep open": counts at once. */
  const keep = useCallback(() => {
    last.current = performance.now();
    void api.lockUse().then((s) => qc.setQueryData(["lock"], s), () => undefined);
  }, [qc]);
  const used = useCallback(
    (e: Event) => {
      // (keys passed on from the presenter window are not trusted: they are counted over there)
      if (!on.current || !e.isTrusted) return;
      if (e.type === "pointermove") {
        const p = e as PointerEvent;
        const before = at.current;
        if (before && Math.hypot(p.screenX - before.x, p.screenY - before.y) < MOVED) return;
        at.current = { x: p.screenX, y: p.screenY };
        if (!before) return; // where the mouse happens to lie says nothing
      }
      const left = (qc.getQueryData(["lock"]) as { seconds_left?: number } | undefined)?.seconds_left ?? 0;
      if (left > 75 && performance.now() - last.current < EVERY_MS) return;
      keep();
    },
    [qc, keep],
  );
  useEffect(() => {
    const kinds = ["keydown", "pointerdown", "pointermove"];
    for (const k of kinds) window.addEventListener(k, used, true);
    return () => {
      for (const k of kinds) window.removeEventListener(k, used, true);
    };
  }, [used]);
  return { used, keep };
}
