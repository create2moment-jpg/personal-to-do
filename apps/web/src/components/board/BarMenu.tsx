import { Check } from "lucide-react";
import { type ButtonHTMLAttributes, type KeyboardEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { cx } from "../../lib/util";

export interface BarItem {
  label: string;
  run: () => void;
  icon?: ReactNode;
  danger?: boolean;
  /** A switch in the menu: on or off. */
  checked?: boolean;
  /** A line above it. */
  apart?: boolean;
}

/**
 * A button of the board's bars with a menu. The menu is drawn on the page itself and placed by the button, so no bar
 * clips it and it stays on the screen at every width. "side": beside the upright tool bar, above it when it lies flat.
 */
export function BarMenu({
  menu,
  items,
  open,
  setOpen,
  side,
  children,
  ...button
}: { menu: string; items: BarItem[]; open: boolean; setOpen: (open: boolean) => void; side?: boolean } & ButtonHTMLAttributes<HTMLButtonElement>) {
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const [at, setAt] = useState<{ left: number; top: number } | null>(null);
  const rows = () => [...(list.current?.querySelectorAll<HTMLElement>("button") ?? [])];

  useLayoutEffect(() => {
    if (!open) return setAt(null);
    const place = () => {
      const r = trigger.current!.getBoundingClientRect();
      const { offsetWidth: w, offsetHeight: h } = list.current!;
      const vw = document.documentElement.clientWidth;
      const vh = window.innerHeight;
      const flat = window.matchMedia("(max-width: 860px)").matches;
      const left = !side ? r.right - w : flat ? r.left : r.right + 10;
      const top = !side ? r.bottom + 4 : flat ? r.top - h - 10 : r.top;
      setAt({ left: Math.max(8, Math.min(left, vw - w - 8)), top: Math.max(8, Math.min(top, vh - h - 8)) });
    };
    place();
    window.addEventListener("resize", place);
    return () => window.removeEventListener("resize", place);
  }, [open, side]);

  const placed = !!at;
  useEffect(() => void (placed && rows()[0]?.focus({ preventScroll: true })), [placed]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => !list.current?.contains(e.target as Node) && !trigger.current?.contains(e.target as Node) && setOpen(false);
    window.addEventListener("pointerdown", outside, true);
    return () => window.removeEventListener("pointerdown", outside, true);
  }, [open, setOpen]);

  const close = () => {
    setOpen(false);
    trigger.current?.focus({ preventScroll: true });
  };
  const onKeys = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey) return;
    e.stopPropagation(); // arrows and letters are not the board's shortcuts here
    const all = rows();
    const n = all.indexOf(document.activeElement as HTMLElement);
    const to = { ArrowDown: n + 1, ArrowUp: n - 1, Home: 0, End: all.length - 1 }[e.key];
    if (to !== undefined) {
      e.preventDefault();
      all[(to + all.length) % all.length]?.focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close();
    }
  };

  return (
    <>
      <button ref={trigger} type="button" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)} {...button}>
        {children}
      </button>
      {open &&
        createPortal(
          <div ref={list} className="menu-pop bar-menu" role="menu" aria-label={menu} style={at ?? { visibility: "hidden" }} onKeyDown={onKeys} onPointerDown={(e) => e.stopPropagation()}>
            {items.map((i) => (
              <button
                key={i.label}
                type="button"
                role={i.checked === undefined ? "menuitem" : "menuitemcheckbox"}
                aria-checked={i.checked}
                className={cx(i.danger && "danger", i.apart && "apart")}
                onClick={() => {
                  close(); // first: what runs may move the focus on
                  i.run();
                }}
              >
                {i.icon}
                <span>{i.label}</span>
                {i.checked && <Check className="on" />}
              </button>
            ))}
          </div>,
          document.body,
        )}
    </>
  );
}
