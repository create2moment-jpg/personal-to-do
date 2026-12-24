import type { Editor } from "@tiptap/react";
import { type CSSProperties, type RefObject, useLayoutEffect, useState } from "react";

/** The panel's width with the space around it, in rem. */
const SIDE = 23;

/** Where the panel starts beside the text, or null when the pane has no room there. */
export function besideText(textRight: number, paneRight: number, rem: number): number | null {
  return paneRight - textRight >= SIDE * rem ? textRight + rem / 2 : null;
}

/** The element of this note that scrolls: its own pane in a split view. */
function paneOf(editor: Editor): HTMLElement | null {
  const own = editor.view.dom.closest<HTMLElement>(".notes-pane-body");
  return own && getComputedStyle(own).display !== "contents" ? own : editor.view.dom.closest<HTMLElement>(".editor-wrap");
}

/**
 * The proposal never lies over the text or the tools above it. Right of the text when there is room, under the tool bar;
 * else under the note, whose pane is made shorter by just the panel's height.
 */
export function usePlace(editor: Editor, panel: RefObject<HTMLElement>, shown: boolean): { side: boolean; style: CSSProperties } {
  const [at, setAt] = useState<{ side: boolean; style: CSSProperties }>({ side: false, style: { visibility: "hidden" } });
  useLayoutEffect(() => {
    if (!shown || editor.isDestroyed) return;
    const pane = paneOf(editor);
    const el = panel.current;
    if (!pane || !el) return;
    const place = () => {
      if (editor.isDestroyed) return;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16;
      const box = pane.getBoundingClientRect();
      const left = besideText(editor.view.dom.getBoundingClientRect().right, box.right, rem);
      let next: { side: boolean; style: CSSProperties };
      if (left !== null) {
        pane.style.marginBottom = "";
        const under = pane.querySelector(".editor-top")?.getBoundingClientRect().bottom ?? box.top;
        const top = Math.round(Math.max(box.top, under) + rem / 2);
        next = { side: true, style: { left: Math.round(left), top, maxHeight: Math.round(pane.getBoundingClientRect().bottom - top - rem / 2) } };
      } else {
        // a phone's bar lies over the end of the pane: the panel stands above it
        const bar = document.querySelector<HTMLElement>(".mobile-bar")?.getBoundingClientRect();
        const full = box.bottom + (parseFloat(pane.style.marginBottom) || 0);
        const under = bar?.height ? Math.max(0, full - bar.top) : 0;
        pane.style.marginBottom = `${el.offsetHeight + under}px`;
        const short = pane.getBoundingClientRect();
        next = { side: false, style: { left: Math.round(short.left), width: Math.round(short.width), top: Math.round(short.bottom) } };
      }
      setAt((was) => (JSON.stringify(was) === JSON.stringify(next) ? was : next));
    };
    place();
    const watch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    for (const x of [el, pane, editor.view.dom]) watch?.observe(x);
    window.addEventListener("resize", place);
    return () => {
      watch?.disconnect();
      window.removeEventListener("resize", place);
      pane.style.marginBottom = "";
    };
  }, [editor, panel, shown]);
  return at;
}
