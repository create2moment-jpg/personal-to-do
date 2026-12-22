import { useEffect, useRef, useState } from "react";
import { type Kept, keptField, type KindName } from "./keptFields";

/**
 * An inline field that saves itself and never loses what was typed (see keptFields.ts). `server` is the text the
 * server has. A `required` field is never saved empty: emptied, it shows the old text again when you leave it.
 * A `hold` field is sent only when it is left (where saving moves the field about), and kept as you type.
 */
export function useKeptField(kind: KindName, id: string, server: string, opts: { required?: boolean; hold?: boolean; onSaved?: (value: string) => void } = {}) {
  const ref = useRef<Kept | null>(null);
  if (!ref.current || ref.current.id !== id || ref.current.kind !== kind) ref.current = keptField(kind, id, server);
  const kept = ref.current;
  const [value, setValue] = useState(() => kept.saver.value);

  useEffect(() => {
    setValue(kept.saver.value);
    kept.listeners.add(setValue);
    return () => {
      kept.listeners.delete(setValue);
      if (kept.saver.dirty) void kept.saver.flush(); // leaving the field: now, not after the pause
    };
  }, [kept]);
  useEffect(() => kept.follow(server), [kept, server]);
  const saved = useRef(opts.onSaved);
  saved.current = opts.onSaved;
  useEffect(() => {
    const tell = (v: string) => saved.current?.(v);
    kept.savedListeners.add(tell);
    return () => void kept.savedListeners.delete(tell);
  }, [kept]);

  return {
    value,
    change: (v: string) => {
      setValue(v);
      if (!opts.required || v.trim()) kept.saver.change(v, opts.hold);
    },
    flush: () => {
      if (opts.required && !value.trim()) setValue(kept.saver.value);
      return kept.saver.flush();
    },
  };
}
