import { NotebookText, Plus } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { putDraft, useDraft } from "../lib/saveInTurn";
import { appendBullet, bulletLine, hasPlainText, parseBullets, removeLastLine, toggleBullet } from "../lib/bullets";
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
  const server = useRef(task.description);
  server.current = task.description;
  const inflight = useRef(0);
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const savedAt = useRef(0); // when the server stored our newest save
  const stored = useRef<string | null>(null); // what that save stored, while others wait
  const failed = useRef<((stored: string) => void)[]>([]);
  /** The queue has ended: only now is it known which of the changes that failed did not arrive with a later one. */
  const ended = () => {
    if (inflight.current > 0) return;
    const text = stored.current ?? server.current;
    stored.current = null;
    if (!failed.current.length) return;
    latest.current = text;
    setLocal(null);
    failed.current.splice(0).forEach((tell) => tell(text));
  };
  // the server's text replaces ours once it is the same, or once nothing is being saved and it is not older than our newest
  // save (an edit made elsewhere); an answer that was asked for before that save would take a tick back
  useEffect(() => {
    if (task.description === latest.current || (inflight.current === 0 && Date.parse(task.updated_at) >= savedAt.current)) {
      latest.current = task.description;
      setLocal(null);
    }
  }, [task.description, task.updated_at]);
  const desc = local ?? task.description;
  latest.current = desc;

  /**
   * Changes the text with `fn` (applied to the newest text) and saves it, one request after the other. The toast's Undo applies
   * `undo` to the newest text then, so a later tick or edit stays; `undo` returns null when the line is not as it was left.
   */
  const apply = (fn: (d: string) => string, message: string, undo: ((d: string) => string | null) | null, onFail?: (stored: string) => void): void => {
    const next = fn(latest.current);
    if (next === latest.current) return;
    latest.current = next;
    setLocal(next);
    inflight.current++;
    chain.current = chain.current
      .then(() => api.updateTask(task.id, { description: next }))
      .then(
        (saved) => {
          savedAt.current = Date.parse(saved.updated_at);
          stored.current = saved.description;
          inflight.current--;
          invalidateTasks();
          ended();
          if (!undo) return;
          toast(message, {
            description: task.title,
            duration: 5000,
            action: {
              label: "Undo",
              onClick: () => {
                const prev = undo(latest.current);
                if (prev === null) toast("That line changed since, so nothing was undone");
                else apply(() => prev, "", null);
              },
            },
          });
        },
        (e: unknown) => {
          inflight.current--;
          toast.error(errorText(e));
          failed.current.push(onFail ?? (() => undefined));
          ended();
        },
      );
  };
  return { desc, apply };
}

export function CardBullets({ task, desc, apply, adding, setAdding, show }: { task: Task; desc: string; apply: ReturnType<typeof useDescription>["apply"]; adding: boolean; setAdding: (v: boolean) => void; show: boolean }) {
  const [open, setOpen] = useState(false);
  const box = `point:${task.id}`;
  const [text, setText] = useDraft(box);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (adding) input.current?.focus();
  }, [adding]);
  const bullets = parseBullets(desc);
  const shown = open ? bullets : bullets.slice(0, SHOWN);
  const add = (checkbox: boolean) => {
    // "[ ] " in front is a checkbox too: a point put back into the box says so
    const t = text.trim().replace(/^\[ \]\s*/, "");
    if (!t) return;
    checkbox ||= t !== text.trim();
    setText("");
    const line = bulletLine(t, checkbox);
    const count = (text: string) => text.split(/\r?\n/).filter((l) => l === line).length;
    const before = count(desc); // a line like this may be there already
    apply(
      (d) => appendBullet(d, t, checkbox),
      checkbox ? "Added a checklist item" : "Added a bullet point",
      (d) => removeLastLine(d, line),
      // not saved: back into its box, and kept there
      (now) => void (count(now) > before || putDraft(box, checkbox ? `[ ] ${t}` : t)),
    );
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
                <input type="checkbox" className="wk-bullet-box" checked={b.checked} aria-label={`${b.text}: ${b.checked ? "ticked, untick" : "tick"}`} onKeyDown={(e) => e.stopPropagation()} {...stop} onChange={() => apply((d) => toggleBullet(d, b.line), b.checked ? `Unticked “${b.text}”` : `Ticked “${b.text}”`, (d) => (parseBullets(d).find((x) => x.line === b.line && x.text === b.text && x.checked === !b.checked) ? toggleBullet(d, b.line) : null))} />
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
      {show && (adding || text) && (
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
      {show && !adding && !text && (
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
