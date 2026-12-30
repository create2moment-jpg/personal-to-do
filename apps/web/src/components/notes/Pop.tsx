import { type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import "../../styles/note-props.css";

/** A small panel under what opened it, on the page itself so that no list or table clips it. */
export function Pop({ anchor, label, onClose, children }: { anchor: HTMLElement; label: string; onClose: () => void; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const close = useRef(onClose);
  close.current = onClose;

  useLayoutEffect(() => {
    const place = () => {
      const r = anchor.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = box.current!;
      const vw = document.documentElement.clientWidth;
      const below = r.bottom + 4;
      const top = below + h > window.innerHeight - 8 ? r.top - h - 4 : below;
      setAt({ left: Math.max(8, Math.min(r.left, vw - w - 8)), top: Math.max(8, top) });
    };
    place();
    const ro = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(place);
    ro?.observe(box.current!);
    window.addEventListener("resize", place);
    return () => (ro?.disconnect(), window.removeEventListener("resize", place));
  }, [anchor]);

  const placed = !!at;
  useEffect(() => void (placed && box.current?.querySelector<HTMLElement>("input, select, [aria-selected=true], button")?.focus({ preventScroll: true })), [placed]);
  useEffect(() => {
    const outside = (e: PointerEvent) => !box.current?.contains(e.target as Node) && !anchor.contains(e.target as Node) && close.current();
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [anchor]);

  const onKeyDown = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey) return;
    e.stopPropagation(); // keys here are not the table's
    const all = [...box.current!.querySelectorAll<HTMLElement>("input, select, button:not(:disabled)")];
    const n = all.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape" || (e.key === "Tab" && n === (e.shiftKey ? 0 : all.length - 1))) {
      e.preventDefault();
      anchor.focus({ preventScroll: true });
      close.current();
    } else if ((e.key === "ArrowDown" || e.key === "ArrowUp") && (e.target as HTMLElement).tagName !== "SELECT") {
      e.preventDefault();
      all[(n + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    }
  };

  return createPortal(
    <div ref={box} className="menu-pop np-pop" role="dialog" aria-label={label} style={at ?? { visibility: "hidden" }} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
      {children}
    </div>,
    document.body,
  );
}
