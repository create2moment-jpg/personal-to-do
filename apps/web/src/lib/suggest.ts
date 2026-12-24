/**
 * Asking the local model before a conversation (B-180): one question at a time, the answer held on the page only. It is
 * in no store: closing what shows it, or locking anything, drops it and stops the model.
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "./errors";
import { onLockSignal } from "./lockSignal";

export interface Suggestion<T> {
  busy: boolean;
  result: T | null;
  error: string;
  /** Asks, unless a question is under way: a double click asks once. */
  run: (ask: (signal: AbortSignal) => Promise<T>) => Promise<void>;
  /** Stops the model and forgets what was there. */
  clear: () => void;
  change: (next: (now: T) => T) => void;
}

export function useSuggestion<T>(): Suggestion<T> {
  const [state, setState] = useState<{ busy: boolean; result: T | null; error: string }>({ busy: false, result: null, error: "" });
  const at = useRef<AbortController | null>(null);
  const clear = useCallback(() => {
    at.current?.abort();
    at.current = null;
    setState({ busy: false, result: null, error: "" });
  }, []);
  const run = useCallback(async (ask: (signal: AbortSignal) => Promise<T>) => {
    if (at.current) return;
    const mine = new AbortController();
    at.current = mine;
    setState({ busy: true, result: null, error: "" });
    try {
      const result = await ask(mine.signal);
      if (at.current === mine) setState({ busy: false, result, error: "" });
    } catch (e) {
      if (at.current === mine) setState({ busy: false, result: null, error: errorText(e) });
    } finally {
      if (at.current === mine) at.current = null;
    }
  }, []);
  const change = useCallback((next: (now: T) => T) => setState((s) => (s.result === null ? s : { ...s, result: next(s.result) })), []);
  useEffect(() => onLockSignal(clear), [clear]);
  useEffect(() => () => at.current?.abort(), []);
  return { ...state, run, clear, change };
}
