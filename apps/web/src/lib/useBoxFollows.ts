/**
 * A text box that is not controlled (the Scratchpad's, the small window's) following text that changes elsewhere:
 * the caret stays beside its words, and a letter being composed is waited for.
 */
import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { afterComposition, moveCaret, replaceFocusedText, typedOnto } from "./takeover";

export function useBoxFollows(ref: RefObject<HTMLTextAreaElement>, body: string | undefined, box: unknown) {
  // the box and the stored text it last agreed with
  const seen = useRef<{ el: HTMLTextAreaElement; text: string } | null>(null);
  const [composed, setComposed] = useState(0);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || body === undefined) return;
    if (seen.current?.el !== el) seen.current = { el, text: el.value };
    if (el.value !== body) {
      if (afterComposition(() => setComposed((n) => n + 1))) return;
      const old = el.value;
      const [a, b] = [el.selectionStart, el.selectionEnd];
      replaceFocusedText(el, old, body);
      if (el.value !== body) {
        el.value = body; // not the focused one: the caret still belongs beside its words
        el.setSelectionRange(moveCaret(old, body, a), moveCaret(old, body, b));
      }
    }
    seen.current.text = body;
  }, [ref, body, box, composed]);

  /** What to store when the box holds `el.value` and the store holds `stored`. */
  return (el: HTMLTextAreaElement, stored: string): string => {
    const base = seen.current?.el === el ? seen.current.text : stored;
    seen.current = { el, text: el.value };
    const next = typedOnto(base, el.value, stored);
    // still differing from the box (merged): the box takes it when the composed letter is in
    if (next !== el.value) setComposed((n) => n + 1);
    return next;
  };
}
