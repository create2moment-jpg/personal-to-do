/**
 * The app's messages. Several that stay lie in a stack; a tap or click (or "n more", which the keyboard and a screen
 * reader reach) opens it as a list that scrolls, so each one can be read, used and closed.
 */
import { useEffect, useState } from "react";
import { Toaster, useSonner } from "sonner";
import "../styles/messages.css";

const inStack = (t: EventTarget | null) => (t instanceof Element ? t.closest("[data-sonner-toast]") : null);
const onControl = (t: EventTarget | null) => t instanceof Element && !!t.closest("button, a, input, textarea, select");

export function Messages({ theme }: { theme: "light" | "dark" | "system" }) {
  const { toasts } = useSonner();
  const [open, setOpen] = useState(false);
  const several = toasts.length > 1;
  if (open && !several) setOpen(false);
  useEffect(() => {
    if (!several) return;
    const click = (e: MouseEvent) => {
      if (e.target instanceof Element && e.target.closest(".msg-more")) return;
      if (!inStack(e.target)) return setOpen(false);
      if (!onControl(e.target)) setOpen(true);
    };
    // in the open list a drag scrolls: the toaster must not take it for a swipe that throws the message away
    const press = (e: PointerEvent) => void (open && inStack(e.target) && !onControl(e.target) && e.stopPropagation());
    const key = (e: KeyboardEvent) => {
      const at = document.activeElement;
      if (e.key !== "Escape" || !open || (at && at !== document.body && !at.closest("[data-sonner-toaster], .msg-more"))) return;
      e.stopPropagation();
      setOpen(false);
      document.querySelector<HTMLElement>(".msg-more")?.focus();
    };
    document.addEventListener("click", click, true);
    document.addEventListener("pointerdown", press, true);
    document.addEventListener("keydown", key, true);
    return () => {
      document.removeEventListener("click", click, true);
      document.removeEventListener("pointerdown", press, true);
      document.removeEventListener("keydown", key, true);
    };
  }, [several, open]);
  const behind = toasts.length - 1;
  return (
    <>
      {several && (
        <button type="button" className="msg-more" aria-expanded={open} aria-label={open ? "Show fewer messages" : `${behind} more message${behind === 1 ? "" : "s"}`} onClick={() => setOpen((v) => !v)}>
          {open ? "Show fewer" : `${behind} more`}
        </button>
      )}
      <Toaster position="bottom-center" theme={theme} richColors={false} closeButton expand={open} visibleToasts={open ? 100 : 3} className={open ? "msg-open" : undefined} toastOptions={{ style: { fontFamily: "var(--font)" } }} />
    </>
  );
}
