import { ChevronDown } from "lucide-react";
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";

export interface MenuItem {
  label: string;
  hint?: string;
  disabled?: boolean;
  onSelect: () => void;
}

/** A small dropdown: opens with Enter, moves with the arrow keys, closes with Esc (which closes only the menu). */
export function ScratchMenu({ label, icon, items, align = "left" }: { label: string; icon?: ReactNode; items: MenuItem[]; align?: "left" | "right" }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);

  // a menu that would run off the window is moved back into it
  useLayoutEffect(() => {
    const pop = root.current?.querySelector<HTMLElement>(".scratch-menu-pop");
    if (!pop) return;
    const { left, right } = pop.getBoundingClientRect();
    const edge = pop.ownerDocument.documentElement.clientWidth - 8; // the small window has a document of its own
    const by = right > edge ? Math.max(edge - right, 8 - left) : left < 8 ? 8 - left : 0;
    if (by) pop.style.translate = `${Math.round(by)}px 0`;
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !root.current?.contains(e.target as Node) && setOpen(false);
    const doc = root.current?.ownerDocument ?? document;
    doc.addEventListener("pointerdown", away);
    root.current?.querySelector<HTMLElement>('[role="menuitem"]:not([disabled])')?.focus();
    return () => doc.removeEventListener("pointerdown", away);
  }, [open]);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!open) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      root.current?.querySelector<HTMLElement>("button")?.focus();
    } else if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
      const at = all.indexOf(root.current?.ownerDocument.activeElement as HTMLElement);
      all[(at + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus();
    } else if (e.key === "Tab") setOpen(false);
  };

  return (
    <div className="scratch-menu" ref={root} onKeyDown={onKeyDown}>
      <button type="button" className="btn sm" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        {icon}
        {label}
        <ChevronDown />
      </button>
      {open && (
        <div className={`menu-pop scratch-menu-pop ${align}`} role="menu" aria-label={label}>
          {items.map((it) => (
            <button
              key={it.label}
              type="button"
              role="menuitem"
              disabled={it.disabled}
              onClick={() => {
                setOpen(false);
                it.onSelect();
              }}
            >
              <span>{it.label}</span>
              {it.hint && <small>{it.hint}</small>}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
