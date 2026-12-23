import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";

/** A second window for the speaker. The board page draws into it, so there is one state and the notes never travel; when the
 *  show ends, the lock closes or the page goes (reload, close), the window goes with it. */
export function PresenterWindow({ win, title, onClosed, children }: { win: Window; title: string; onClosed: () => void; children: React.ReactNode }) {
  const [root, setRoot] = useState<HTMLElement | null>(null);
  const closing = useRef<ReturnType<typeof setTimeout>>();
  const gone = useRef(onClosed);
  gone.current = onClosed;
  useEffect(() => {
    clearTimeout(closing.current);
    const doc = win.document;
    doc.head.replaceChildren();
    doc.body.replaceChildren();
    for (const el of document.head.querySelectorAll('style, link[rel="stylesheet"]')) {
      const copy = doc.importNode(el, true) as HTMLLinkElement;
      if (el instanceof HTMLLinkElement) copy.href = el.href;
      doc.head.appendChild(copy);
    }
    // the theme, the motion setting and the fonts hang on the root element: keep them the same as here
    const theme = () => {
      for (const a of [...document.documentElement.attributes]) doc.documentElement.setAttribute(a.name, a.value);
      for (const a of [...doc.documentElement.attributes]) if (!document.documentElement.hasAttribute(a.name)) doc.documentElement.removeAttribute(a.name);
      doc.body.className = document.body.className;
    };
    theme();
    const watch = new MutationObserver(theme);
    watch.observe(document.documentElement, { attributes: true });
    const box = doc.createElement("div");
    box.className = "b-presenter-root";
    doc.body.appendChild(box);
    setRoot(box);
    // the keys work here as on the screen with the slides
    const key = (e: KeyboardEvent) => {
      if ((e.key === "Enter" || e.key === " ") && (e.target as Element).closest?.("button")) return; // presses the button
      const same = new KeyboardEvent(e.type, e);
      window.dispatchEvent(same);
      if (same.defaultPrevented) e.preventDefault();
    };
    win.addEventListener("keydown", key);
    win.addEventListener("keyup", key);
    const leave = () => win.close();
    window.addEventListener("pagehide", leave);
    const closed = setInterval(() => win.closed && gone.current(), 400); // closed by hand
    win.focus();
    return () => {
      watch.disconnect();
      clearInterval(closed);
      window.removeEventListener("pagehide", leave);
      win.removeEventListener("keydown", key);
      win.removeEventListener("keyup", key);
      box.remove(); // nothing of the board stays in it, even for a moment
      // (a moment later: React's development mode takes an effect down and puts it straight back)
      closing.current = setTimeout(() => win.close(), 0);
    };
  }, [win]);
  useEffect(() => {
    win.document.title = `Presenter · ${title}`;
  }, [win, title]);
  return root ? createPortal(children, root) : null;
}
