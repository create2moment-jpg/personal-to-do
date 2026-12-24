import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { LockCover } from "../../Lock";

/** A second window for the speaker. The board page draws into it, so there is one state and the notes never travel; when the
 *  show ends, the lock closes or the page goes (reload, close), the window goes with it. */
export function PresenterWindow({ win, title, onClosed, onUse, children }: { win: Window; title: string; onClosed: () => void; onUse: (e: Event) => void; children: React.ReactNode }) {
  /** Counts the times the window was found blank (F5 there) and has to be drawn again. */
  const [again, setAgain] = useState(0);
  const use = useRef(onUse);
  use.current = onUse;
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
    const used = (e: Event) => use.current(e);
    const kinds = ["keydown", "pointerdown", "pointermove"];
    for (const k of kinds) win.addEventListener(k, used, true);
    const leave = () => win.close();
    window.addEventListener("pagehide", leave);
    // closed by hand, or reloaded there (which leaves a blank page with nothing of ours in it)
    const closed = setInterval(() => {
      if (win.closed) return gone.current();
      if (win.document.readyState === "complete" && (box.ownerDocument !== win.document || !box.isConnected)) setAgain((n) => n + 1);
    }, 400);
    win.focus();
    return () => {
      watch.disconnect();
      clearInterval(closed);
      window.removeEventListener("pagehide", leave);
      win.removeEventListener("keydown", key);
      win.removeEventListener("keyup", key);
      for (const k of kinds) win.removeEventListener(k, used, true);
      box.remove(); // nothing of the board stays in it, even for a moment
      // (a moment later: React's development mode takes an effect down and puts it straight back)
      closing.current = setTimeout(() => win.close(), 0);
    };
  }, [win, again]);
  useEffect(() => {
    win.document.title = `Presenter · ${title}`;
  }, [win, title, again]);
  return root ? (
    <>
      {createPortal(children, root)}
      <LockCover where={win} />
    </>
  ) : null;
}
