import { useEffect, useRef, useState } from "react";
import { joinEdits } from "../../../lib/slideOrder";

/** A text field of the slide list. It is saved when it is left, and typed words are never lost: the board asks for them when
 *  the page or the lock closes (`held`), and they are joined to what another window saved meanwhile. */
export function useHeldText(stored: string, save: (text: string) => void, held: Set<() => boolean>, between: string) {
  const [draft, setDraft] = useState<string | null>(null);
  const typed = useRef<{ was: string; text: string } | null>(null);
  const latest = useRef({ stored, save });
  latest.current = { stored, save };
  const flush = () => {
    const t = typed.current;
    if (!t) return false;
    typed.current = null;
    const { stored: now, save } = latest.current;
    const next = joinEdits(t.was, now, t.text, between);
    if (next === now) return false;
    latest.current.stored = next;
    save(next);
    return true;
  };
  const flushRef = useRef(flush);
  flushRef.current = flush;
  useEffect(() => {
    const ask = () => flushRef.current();
    held.add(ask);
    return () => {
      ask(); // closed with the field still open: no blur comes then
      held.delete(ask);
    };
  }, [held]);
  return {
    value: draft ?? stored,
    onChange: (e: { target: { value: string } }) => {
      typed.current = { was: typed.current?.was ?? stored, text: e.target.value };
      setDraft(e.target.value);
    },
    onBlur: () => {
      flush();
      setDraft(null);
    },
    /** Escape: what was typed here is not wanted. */
    revert: () => {
      typed.current = null;
      setDraft(null);
    },
  };
}
