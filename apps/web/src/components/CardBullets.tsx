import { NotebookText, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { appendBullet, hasPlainText, parseBullets, toggleBullet } from "../lib/bullets";
import { errorText } from "../lib/errors";
import { invalidateTasks } from "../lib/queries";
import type { Task } from "../lib/types";
import { cx } from "../lib/util";

const SHOWN = 3;
const stop = { onPointerDown: (e: React.PointerEvent) => e.stopPropagation(), onClick: (e: React.MouseEvent) => e.stopPropagation() };

/**
 * A task's description as bullet points on its Week card: up to three, "+N more" opens the rest in place, "[ ]" items are
 * checkboxes that save straight into the description text (with Undo), and "+ point" appends a line. The text is kept in
 * step locally while the save is in flight, so the card does not flicker.
 */
export function useDescription(task: Task) {
  const [local, setLocal] = useState<string | null>(null);
  const latest = useRef(task.description);
  useEffect(() => setLocal(null), [task.description]);
  const desc = local ?? task.description;
  latest.current = desc;
  const save = async (next: string, message: string) => {
    const before = latest.current;
    if (next === before) return;
    latest.current = next;
    setLocal(next);
    try {
      await api.updateTask(task.id, { description: next });
      invalidateTasks();
      toast(message, {
        description: task.title,
        duration: 5000,
        action: {
          label: "Undo",
          onClick: () => {
            latest.current = before;
            setLocal(before);
            api.updateTask(task.id, { description: before }).then(() => invalidateTasks(), (e) => toast.error(errorText(e)));
          },
        },
      });
    } catch (e) {
      latest.current = before;
      setLocal(null);
      toast.error(errorText(e));
    }
  };
  return { desc, save };
}

export function CardBullets({ task, desc, save, adding, setAdding, show }: { task: Task; desc: string; save: (next: string, message: string) => Promise<void>; adding: boolean; setAdding: (v: boolean) => void; show: boolean }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);
  const bullets = parseBullets(desc);
  const shown = open ? bullets : bullets.slice(0, SHOWN);
  const add = (checkbox: boolean) => {
    const t = text.trim();
    if (!t) return;
    setText("");
    void save(appendBullet(desc, t, checkbox), checkbox ? "Added a checklist item" : "Added a bullet point");
  };
  return (
    <>
      {show && bullets.length > 0 && (
        <ul className="wk-bullets" aria-label={`Bullet points of ${task.title}`}>
          {shown.map((b) => (
            <li key={b.line} className={cx(b.checked && "ticked")}>
              {b.checked === null ? (
                <span className="wk-bullet-dot" aria-hidden>
                  •
                </span>
              ) : (
                <input type="checkbox" className="wk-bullet-box" checked={b.checked} aria-label={`${b.text}: ${b.checked ? "ticked, untick" : "tick"}`} onKeyDown={(e) => e.stopPropagation()} {...stop} onChange={() => void save(toggleBullet(desc, b.line), b.checked ? `Unticked “${b.text}”` : `Ticked “${b.text}”`)} />
              )}
              <span className="wk-bullet-text" title={b.text}>
                {b.text}
              </span>
            </li>
          ))}
          {bullets.length > SHOWN && (
            <li>
              <button type="button" className="wk-bullet-more" aria-expanded={open} onKeyDown={(e) => e.stopPropagation()} {...stop} onClick={(e) => (e.stopPropagation(), setOpen(!open))}>
                {open ? "Show fewer" : `+${bullets.length - SHOWN} more`}
              </button>
            </li>
          )}
        </ul>
      )}
      {show && adding && (
        <input
          ref={input}
          className="wk-point-input"
          value={text}
          placeholder="Add a point (Enter adds, Shift+Enter makes it a checkbox, Esc closes)"
          aria-label={`New bullet point for ${task.title}`}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter") {
              e.preventDefault();
              add(e.shiftKey);
            } else if (e.key === "Escape") {
              e.preventDefault();
              setText("");
              setAdding(false);
              (e.currentTarget.closest(".wk-card") as HTMLElement | null)?.focus();
            }
          }}
          onBlur={() => {
            if (!text.trim()) setAdding(false);
          }}
          {...stop}
        />
      )}
      {show && !adding && (
        <button type="button" className="wk-addpoint" aria-label={`Add a bullet point to ${task.title}`} title="Add a bullet point (press . on the card)" onKeyDown={(e) => e.stopPropagation()} {...stop} onClick={(e) => (e.stopPropagation(), setAdding(true))}>
          <Plus /> point
        </button>
      )}
      {hasPlainText(desc) && (
        <span className="wk-hasnotes" title="Has notes: open the task to read them">
          <NotebookText aria-hidden />
          <span className="sr-only">Has notes</span>
        </span>
      )}
    </>
  );
}
