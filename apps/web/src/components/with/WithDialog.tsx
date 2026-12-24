/**
 * "With…" (B-180): pick the person a task is with. It stays the owner's task; this only says who has it now.
 * A filter box and the people below it: type, arrows, Enter.
 */
import { useQueryClient } from "@tanstack/react-query";
import { Check, Plus, UserRound } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { invalidateTasks, usePeople } from "../../lib/queries";
import { tryUndo } from "../../lib/tryUndo";
import type { Task } from "../../lib/types";
import { closeWith, useAskedWith } from "../../lib/withStore";
import { Dialog } from "../primitives";
import "../../styles/prepare.css";

export function WithDialog() {
  const task = useAskedWith();
  return (
    <Dialog open={task !== null} onClose={closeWith} label="With somebody" width={420}>
      {task && <Body key={task.id} task={task} close={closeWith} />}
    </Dialog>
  );
}

function Body({ task, close }: { task: Task; close: () => void }) {
  const qc = useQueryClient();
  const { data: people = [], isSuccess } = usePeople();
  const [q, setQ] = useState("");
  const busy = useRef(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const wanted = q.trim().toLowerCase();
  const shown = people.filter((p) => p.name.toLowerCase().includes(wanted)).slice(0, 50);
  const fresh = isSuccess && wanted && !people.some((p) => p.name.toLowerCase() === wanted);

  const give = async (who: { id: string; name: string } | null) => {
    if (busy.current) return; // a double click or Enter twice is one handover
    busy.current = true;
    try {
      if ((who?.id ?? null) === task.with_person_id) return close();
      await api.updateTask(task.id, { with_person_id: who?.id ?? null });
      invalidateTasks(qc);
      const before = { with_person_id: task.with_person_id, with_since: task.with_since };
      close();
      toast.success(who ? `With ${who.name}` : "No longer with anybody", {
        description: task.title,
        action: {
          label: "Undo",
          onClick: () => tryUndo(() => api.updateTask(task.id, before).then(() => invalidateTasks(qc))),
        },
      });
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };
  const add = async () => {
    if (busy.current) return;
    busy.current = true;
    try {
      const p = await api.addPerson(q.trim());
      void qc.invalidateQueries({ queryKey: ["people"] });
      void qc.invalidateQueries({ queryKey: ["people-overview"] });
      busy.current = false;
      await give(p);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      busy.current = false;
    }
  };
  const move = (e: KeyboardEvent) => {
    if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
    e.preventDefault();
    const items = [...(list.current?.querySelectorAll<HTMLElement>("button") ?? [])];
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next = e.key === "ArrowDown" ? at + 1 : at - 1;
    if (next < 0) input.current?.focus();
    else items[Math.min(next, items.length - 1)]?.focus();
  };

  return (
    <div className="with-dialog" onKeyDown={move}>
      <h3>With…</h3>
      <p className="faint with-task">{task.title}</p>
      <input
        ref={input}
        className="input"
        data-autofocus
        value={q}
        placeholder="Who has it?"
        aria-label="Find a person"
        onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          if (shown[0]) void give(shown[0]);
          else if (fresh) void add();
        }}
      />
      <div ref={list} className="with-list" role="group" aria-label="People">
        {shown.map((p) => (
          <button key={p.id} type="button" className="with-item" aria-pressed={p.id === task.with_person_id} onClick={() => void give(p)}>
            <UserRound aria-hidden /> <span>{p.name}</span>
            {p.id === task.with_person_id && <Check aria-hidden />}
          </button>
        ))}
        {fresh && (
          <button type="button" className="with-item" onClick={() => void add()}>
            <Plus aria-hidden /> <span>Add “{q.trim()}” to People</span>
          </button>
        )}
        {task.with_person_id && !wanted && (
          <button type="button" className="with-item faint" onClick={() => void give(null)}>
            Nobody
          </button>
        )}
        {isSuccess && !people.length && !wanted && <p className="faint">Type a name to add the first person.</p>}
      </div>
    </div>
  );
}
