import { useQuery } from "@tanstack/react-query";
import { ArrowLeftRight, Columns2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { ApiError, api } from "../lib/api";
import { keys } from "../lib/queries";
import { cx } from "../lib/util";
import { pickerMatches } from "./notesSplit";
import "../styles/notes-split.css";

export type PaneRole = "main" | "beside";

/**
 * The Notes editor area: one note as before, or two panes side by side.
 * Panes are keyed by note id, so swapping or promoting a pane moves it without remounting its editor
 * (and so without losing unsaved text or the cursor).
 */
export function NotesSplit({ main, beside, render, onSwap, onClose, onGone }: { main: string; beside: string | null; render: (id: string, role: PaneRole) => ReactNode; onSwap: () => void; onClose: (role: PaneRole) => void; onGone: () => void }) {
  const panes: { id: string; role: PaneRole }[] = [{ id: main, role: "main" }, ...(beside ? [{ id: beside, role: "beside" as const }] : [])];
  return (
    <div className={cx("editor-wrap", beside && "split")}>
      {panes.map((p) => (
        <Pane key={p.id} id={p.id} role={p.role} split={!!beside} onSwap={onSwap} onClose={() => onClose(p.role)} onGone={onGone}>
          {render(p.id, p.role)}
        </Pane>
      ))}
    </div>
  );
}

function Pane({ id, role, split, onSwap, onClose, onGone, children }: { id: string; role: PaneRole; split: boolean; onSwap: () => void; onClose: () => void; onGone: () => void; children: ReactNode }) {
  const { data: note, error } = useQuery({
    queryKey: keys.note(id),
    queryFn: () => api.note(id),
    enabled: split,
    retry: (n, e) => !(e instanceof ApiError && e.status === 404) && n < 2,
  });
  const gone = role === "beside" && error instanceof ApiError && error.status === 404;
  useEffect(() => {
    if (gone) onGone();
  }, [gone, onGone]);
  return (
    <div className="notes-pane" data-note-pane={role} data-note-id={id}>
      {split && (
        <div className="notes-pane-head">
          <span className="pane-title">{note?.title ?? "…"}</span>
          <button className="btn icon sm ghost" aria-label="Swap panes" title="Swap panes" onClick={onSwap}>
            <ArrowLeftRight />
          </button>
          <button className="btn icon sm ghost" aria-label="Close this pane" title="Close this pane" onClick={onClose}>
            <X />
          </button>
        </div>
      )}
      <div className="notes-pane-body">{children}</div>
    </div>
  );
}

/** Toolbar button + small popover to choose a note to open beside the current one. */
export function BesidePicker({ currentId, onPick }: { currentId: string; onPick: (id: string) => void }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [index, setIndex] = useState(0);
  const root = useRef<HTMLSpanElement>(null);
  const { data: titles = [] } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles, staleTime: 30_000 });
  const matches = pickerMatches(titles, currentId, q).slice(0, 50);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", down);
    return () => document.removeEventListener("mousedown", down);
  }, [open]);
  const close = () => (setOpen(false), setQ(""), setIndex(0));
  const choose = (id: string) => (close(), onPick(id));
  return (
    <span className="beside-wrap" ref={root}>
      <button className="btn icon sm ghost" aria-label="Open a note beside this one" title="Open a note beside this one (or Ctrl/Cmd+click a note)" aria-expanded={open} onClick={() => (open ? close() : setOpen(true))}>
        <Columns2 />
      </button>
      {open && (
        <div className="beside-picker" role="dialog" aria-label="Open beside" onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), close())}>
          <input
            className="input"
            autoFocus
            aria-label="Find a note"
            placeholder="Find a note"
            value={q}
            onChange={(e) => (setQ(e.target.value), setIndex(0))}
            onKeyDown={(e) => {
              if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                e.preventDefault();
                if (matches.length) setIndex((index + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
              } else if (e.key === "Enter") {
                e.preventDefault();
                const m = matches[Math.min(index, matches.length - 1)];
                if (m) choose(m.id);
              }
            }}
          />
          <div className="beside-list">
            {matches.map((t, i) => (
              <button key={t.id} className={cx(i === index && "on")} title={t.title} onClick={() => choose(t.id)}>
                {t.title || "Untitled"}
              </button>
            ))}
            {matches.length === 0 && <div className="faint" style={{ padding: "6px 8px", fontSize: "0.82rem" }}>No other notes match.</div>}
          </div>
        </div>
      )}
    </span>
  );
}
