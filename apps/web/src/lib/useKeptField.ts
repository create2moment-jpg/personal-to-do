import { useCallback, useEffect, useRef, useState } from "react";
import { type Kept, keptField, type KindName } from "./keptFields";
import { afterComposition, replaceFocusedText } from "./takeover";

/**
 * An inline field that saves itself and never loses what was typed (see keptFields.ts). `server` is the text the
 * server has. A `required` field is never saved empty: emptied, it shows the old text again when you leave it.
 * A `hold` field is sent only when it is left (where saving moves the field about), and kept as you type.
 * A `twin` field is on the page more than once: the others follow letter by letter.
 */
export function useKeptField(kind: KindName, id: string, server: string, opts: { required?: boolean; hold?: boolean; secret?: boolean; twin?: boolean; onSaved?: (value: string) => void } = {}) {
  const ref = useRef<Kept | null>(null);
  if (!ref.current || ref.current.id !== id || ref.current.kind !== kind) ref.current = keptField(kind, id, server);
  const kept = ref.current;
  kept.keepSecret(!!opts.secret);
  const [value, setValue] = useState(() => kept.saver.value);

  /** The field itself (`ref` below): the only element whose caret is ever moved. */
  const element = useRef<HTMLInputElement | HTMLTextAreaElement | null>(null);
  const attach = useCallback((el: HTMLInputElement | HTMLTextAreaElement | null) => void (element.current = el), []);
  useEffect(() => {
    setValue(kept.saver.value);
    // this field's own element: another one may hold the same text
    const show = (v: string, old?: string) => {
      if (old !== undefined) replaceFocusedText(element.current, old, v);
      setValue(v);
    };
    kept.listeners.add(show);
    return () => {
      kept.listeners.delete(show);
      if (kept.saver.dirty) void kept.saver.flush(); // leaving the field: now, not after the pause
    };
  }, [kept]);
  const [composed, setComposed] = useState(0);
  useEffect(() => {
    if (afterComposition(() => setComposed((n) => n + 1))) return; // text from elsewhere waits for the letter being composed
    const old = kept.saver.value;
    kept.follow(server);
    replaceFocusedText(element.current, old, kept.saver.value);
  }, [kept, server, composed]);
  /** The text before the typing that is going on now: what an emptied field goes back to. */
  const start = useRef<string | null>(null);
  useEffect(() => void (start.current = null), [kept]);
  const saved = useRef(opts.onSaved);
  saved.current = opts.onSaved;
  useEffect(() => {
    const tell = (v: string) => saved.current?.(v);
    kept.savedListeners.add(tell);
    return () => void kept.savedListeners.delete(tell);
  }, [kept]);

  return {
    ref: attach,
    value,
    change: (v: string) => {
      setValue(v);
      if (!opts.required) {
        kept.saver.change(v, opts.hold);
        if (opts.twin) kept.listeners.forEach((l) => l(v));
        return;
      }
      start.current ??= kept.saver.value;
      // emptied: nothing of this typing is to be saved, not even a letter that was left of it
      if (v.trim()) kept.saver.change(v, opts.hold);
      else kept.saver.change(start.current, true);
    },
    /** The last save did not arrive. */
    failing: () => kept.saver.failing || kept.saver.atRisk,
    /** Typed, and the server does not have it: also while a question about it is open. */
    unsaved: () => kept.saver.dirty,
    flush: () => {
      if (opts.required && !value.trim()) setValue(kept.saver.value);
      start.current = null;
      return kept.saver.flush();
    },
  };
}
