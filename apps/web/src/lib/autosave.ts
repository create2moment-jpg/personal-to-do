import { useEffect, useRef } from "react";

/**
 * Save a form's value shortly after the last change, and never lose it: pending changes are
 * written when the form unmounts (tab switch, navigation, closing) and when the page is hidden.
 * `save` must not depend on being mounted; it receives the latest value.
 */
export function useAutosave<T>(value: T, save: (value: T) => void | Promise<unknown>, delay = 900) {
  const latest = useRef(value);
  const saved = useRef(JSON.stringify(value)); // what the server already has
  const saveRef = useRef(save);
  saveRef.current = save;
  latest.current = value;

  const flush = useRef(() => {
    const now = JSON.stringify(latest.current);
    if (now === saved.current) return;
    saved.current = now;
    void Promise.resolve(saveRef.current(latest.current)).catch(() => {
      saved.current = ""; // failed: try again at the next change or flush
    });
  });

  useEffect(() => {
    if (JSON.stringify(value) === saved.current) return;
    const t = setTimeout(flush.current, delay);
    return () => clearTimeout(t);
  }, [value, delay]);

  useEffect(() => {
    const f = flush.current;
    const onHide = () => document.visibilityState === "hidden" && f();
    document.addEventListener("visibilitychange", onHide);
    window.addEventListener("pagehide", f);
    return () => {
      document.removeEventListener("visibilitychange", onHide);
      window.removeEventListener("pagehide", f);
      f(); // unmount
    };
  }, []);

  /** Mark the current value as saved (after an explicit Save button). */
  return {
    markSaved: () => {
      saved.current = JSON.stringify(latest.current);
    },
    flush: () => flush.current(),
  };
}
