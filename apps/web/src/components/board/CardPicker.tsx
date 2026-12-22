import { useQuery } from "@tanstack/react-query";
import { ListTodo, StickyNote } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";

export function CardPicker({ onClose, onPick }: { onClose: () => void; onPick: (refType: "task" | "note", id: string) => void }) {
  const [q, setQ] = useState("");
  const { data: tasks = [] } = useQuery({ queryKey: ["tasks", "board-picker"], queryFn: () => api.tasks({ top_level: true }) });
  const { data: notes = [] } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles });
  const m = q.trim().toLowerCase();
  const t = tasks.filter((x) => x.status !== "done" && x.title.toLowerCase().includes(m)).slice(0, 8);
  const n = notes.filter((x) => x.title.toLowerCase().includes(m)).slice(0, 8);
  return (
    <div className="b-picker-backdrop" onPointerDown={onClose}>
      <div className="card b-picker" role="dialog" aria-label="Add a card" onPointerDown={(e) => e.stopPropagation()}>
        <input className="input" autoFocus placeholder="Find a task or note…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Escape" && onClose()} aria-label="Find a task or note" />
        <div className="section-label">Tasks</div>
        {t.map((x) => (
          <button key={x.id} onClick={() => onPick("task", x.id)}>
            <ListTodo size={13} /> {x.title}
            {x.kind !== "task" && <span className="faint"> · {x.kind}</span>}
          </button>
        ))}
        {t.length === 0 && <div className="faint">No open tasks match.</div>}
        <div className="section-label">Notes</div>
        {n.map((x) => (
          <button key={x.id} onClick={() => onPick("note", x.id)}>
            <StickyNote size={13} /> {x.title}
          </button>
        ))}
        {n.length === 0 && <div className="faint">No notes match.</div>}
      </div>
    </div>
  );
}
