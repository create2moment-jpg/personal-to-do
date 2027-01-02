import { AnimatePresence, motion } from "framer-motion";
import { cx } from "../lib/util";
import type { LucideIcon } from "lucide-react";
import { type ReactNode, type RefObject, useCallback, useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import type { TaskStatus } from "../lib/types";

export const spring = { type: "spring", stiffness: 520, damping: 38, mass: 0.7 } as const;

export function Kbd({ children }: { children: ReactNode }) {
  return <kbd className="kbd">{children}</kbd>;
}

export function Keys({ combo }: { combo: string }) {
  if (combo.includes(" + ")) {
    // "Ctrl + key left of 1": each side is one key cap, spoken the way it is written
    return (
      <>
        {combo.split(" + ").map((k, i) => (
          <span key={i}>
            {i > 0 && " + "}
            <Kbd>{k}</Kbd>
          </span>
        ))}
      </>
    );
  }
  return (
    <>
      {combo.split(" ").map((k, i) => (
        <Kbd key={i}>{k}</Kbd>
      ))}
    </>
  );
}

export function StatusDot({ status }: { status: TaskStatus }) {
  return <span className={`status-dot ${status}`} aria-hidden />;
}

/** Centered modal with backdrop. Closes on Escape and backdrop click. */
export function Dialog({
  open,
  onClose,
  children,
  label,
  width,
}: {
  open: boolean;
  onClose: () => void;
  children: ReactNode;
  label: string;
  width?: number;
}) {
  const close = useFlushedClose(onClose);
  const opening = useOpening(open);
  const trap = useFocusTrap<HTMLDivElement>(open);
  useEscape(open, close, trap);
  return createPortal(
    <AnimatePresence key={opening}>
      {open && (
        <>
          <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.15 }} onClick={close} />
          <div className="dialog-wrap" onClick={close}>
            <motion.div
              ref={trap}
              tabIndex={-1}
              className="dialog"
              role="dialog"
              aria-modal
              aria-label={label}
              style={width ? { width: `min(${width}px, calc(100vw - 24px))` } : undefined}
              initial={{ opacity: 0, scale: 0.97, y: -8 }}
              animate={{ opacity: 1, scale: 1, y: 0 }}
              exit={{ opacity: 0, scale: 0.98, y: -4 }}
              transition={{ duration: 0.16, ease: [0.2, 0.8, 0.2, 1] }}
              onClick={(e) => e.stopPropagation()}
            >
              {children}
            </motion.div>
          </div>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/** Right-hand slide-over panel. */
export function Sheet({ open, onClose, children, label }: { open: boolean; onClose: () => void; children: ReactNode; label: string }) {
  const close = useFlushedClose(onClose);
  const opening = useOpening(open);
  const trap = useFocusTrap<HTMLElement>(open);
  useEscape(open, close, trap);
  return createPortal(
    <AnimatePresence key={opening}>
      {open && (
        <>
          <motion.div className="overlay" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={{ duration: 0.18 }} onClick={close} />
          <motion.aside
            ref={trap}
            tabIndex={-1}
            className="sheet"
            role="dialog"
            aria-modal
            aria-label={label}
            initial={{ x: 40, opacity: 0 }}
            animate={{ x: 0, opacity: 1 }}
            exit={{ x: 40, opacity: 0 }}
            transition={spring}
          >
            {children}
          </motion.aside>
        </>
      )}
    </AnimatePresence>,
    document.body,
  );
}

/**
 * Closing must never lose what is being typed: fields save on blur, and Escape or a backdrop
 * click would otherwise remove them without a blur. Blur the focused field first.
 */
function useFlushedClose(onClose: () => void) {
  const ref = useRef(onClose);
  ref.current = onClose;
  return useCallback(() => {
    const el = document.activeElement;
    if (el instanceof HTMLElement && el !== document.body) el.blur();
    ref.current();
  }, []);
}

/**
 * A new number for each opening, used as the key: opening again is a new panel, and one still fading out goes at once.
 * Brought back in the moment its fade-out ended, the old panel was removed all the same and stayed invisible.
 */
export function useOpening(open: boolean): number {
  const state = useRef({ n: 0, open: false });
  if (open && !state.current.open) state.current.n += 1;
  state.current.open = open;
  return state.current.n;
}

const FOCUSABLE = 'a[href], summary, button:not([disabled]), input:not([disabled]):not([type="hidden"]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])';
const trapStack: HTMLElement[] = [];

function focusables(root: HTMLElement): HTMLElement[] {
  return [...root.querySelectorAll<HTMLElement>(FOCUSABLE)].filter((el) => el.getClientRects().length > 0 && getComputedStyle(el).visibility !== "hidden");
}

/**
 * Modal focus: move focus inside on open (the first field marked data-autofocus, else the first
 * control, else the dialog itself), keep Tab inside, and give focus back to the opener on close.
 * Only the topmost open modal traps, so a dialog opened over a panel works.
 */
function useFocusTrap<T extends HTMLElement>(open: boolean): RefObject<T> {
  const ref = useRef<T>(null);
  // Who had focus when it opened: read while rendering, before autofocus inside the modal moves it.
  const opener = useRef<HTMLElement | null>(null);
  const wasOpen = useRef(false);
  if (open && !wasOpen.current && typeof document !== "undefined") opener.current = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  wasOpen.current = open;
  useEffect(() => {
    if (!open) return;
    const root = ref.current;
    if (root) {
      trapStack.push(root);
      if (!root.contains(document.activeElement)) (root.querySelector<HTMLElement>("[data-autofocus]") ?? focusables(root)[0] ?? root).focus({ preventScroll: true });
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Tab" || !root || trapStack[trapStack.length - 1] !== root) return;
      const items = focusables(root);
      if (items.length === 0) {
        e.preventDefault();
        root.focus();
        return;
      }
      const first = items[0]!;
      const last = items[items.length - 1]!;
      const active = document.activeElement;
      if (!root.contains(active)) {
        e.preventDefault();
        (e.shiftKey ? last : first).focus();
      } else if (e.shiftKey && (active === first || active === root)) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && active === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKey, true);
    return () => {
      document.removeEventListener("keydown", onKey, true);
      if (root) {
        const at = trapStack.lastIndexOf(root);
        if (at >= 0) trapStack.splice(at, 1);
      }
      // give focus back, unless something else already took it (e.g. another dialog opened)
      const now = document.activeElement;
      const back = opener.current;
      if (back?.isConnected && (now === document.body || !now || (root?.contains(now) ?? true))) back.focus({ preventScroll: true });
    };
  }, [open]);
  return ref;
}

/**
 * Escape closes only the topmost open modal: the one at the top of the focus-trap stack. This is
 * the single place Escape is handled for dialogs and sheets, so stacked overlays (⌘K over a task
 * sheet) peel off one at a time.
 */
function useEscape(active: boolean, onClose: () => void, modal: RefObject<HTMLElement>) {
  useEffect(() => {
    if (!active) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      const root = modal.current;
      if (!root || trapStack[trapStack.length - 1] !== root) return;
      e.stopImmediatePropagation();
      e.stopPropagation();
      onClose();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [active, onClose, modal]);
}

/** action: what to do about it, a button. */
export function EmptyState({ icon: Icon, title, action, children }: { icon: LucideIcon; title: string; action?: ReactNode; children?: ReactNode }) {
  return (
    <div className="empty">
      <div className="empty-icon">
        <Icon />
      </div>
      <h4>{title}</h4>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

/** A number that stands for itself. lead: the one of the page that judges, twice as wide. Nothing counted yet steps back. */
export function Kpi({ label, value, sub, warn, lead }: { label: string; value: ReactNode; sub?: string; warn?: boolean; lead?: boolean }) {
  return (
    <div className={cx("stat", warn && "warn", lead && "lead")} data-zero={value === "0" || undefined}>
      <div className="stat-label">{label}</div>
      <div className="stat-value">{value}</div>
      {sub && <div className="stat-sub">{sub}</div>}
    </div>
  );
}

/** How something is counted or meant: there for who wants to know, folded for everybody else. */
export function Explain({ title = "How this is counted", children }: { title?: string; children: ReactNode }) {
  return (
    <details className="explain">
      <summary>{title}</summary>
      <div>{children}</div>
    </details>
  );
}

export function ProgressRing({ value, size = 64, stroke = 6, label }: { value: number; size?: number; stroke?: number; label?: string }) {
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const v = Math.max(0, Math.min(1, value));
  return (
    <div className="ring" style={{ width: size, height: size }} role="img" aria-label={label ?? `${Math.round(v * 100)}%`}>
      <svg width={size} height={size}>
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="var(--bg-sunken)" strokeWidth={stroke} />
        <motion.circle
          cx={size / 2}
          cy={size / 2}
          r={r}
          fill="none"
          stroke="url(#ring-grad)"
          strokeWidth={stroke}
          strokeLinecap="round"
          strokeDasharray={c}
          initial={{ strokeDashoffset: c }}
          animate={{ strokeDashoffset: c * (1 - v) }}
          transition={{ duration: 0.8, ease: [0.2, 0.8, 0.2, 1] }}
        />
        <defs>
          <linearGradient id="ring-grad" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0%" stopColor="var(--glow-1, var(--accent))" />
            <stop offset="100%" stopColor="var(--glow-2, var(--green))" />
          </linearGradient>
        </defs>
      </svg>
      <div className="ring-label">{Math.round(v * 100)}%</div>
    </div>
  );
}
