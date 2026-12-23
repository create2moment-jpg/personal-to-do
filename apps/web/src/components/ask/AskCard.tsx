/** "Ask and prepare" on the Assistant page (B-140). The local model looks things up itself, each lookup shown as it
 *  happens; for three jobs it prepares steps that do nothing until the ticked ones are approved. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Search, Square, Undo2, X } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { ask, type AskEvent, askStore, NOTHING_KEPT, type Picked } from "../../lib/ask";
import { errorText } from "../../lib/errors";
import type { AssistantAnswer } from "../../lib/types";
import { cx, formatMinutes, isoDay } from "../../lib/util";
import "../../styles/ask.css";

const dayName = (iso: string) => new Date(`${iso}T12:00:00`).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });

export function AskCard({ answer }: { answer: (a: AssistantAnswer) => ReactNode }) {
  const { data: status } = useQuery({ queryKey: ["ask-status"], queryFn: ask.status, staleTime: 0, refetchOnMount: "always" });
  if (!status?.on) return null; // switched off, or no local model: no trace of it
  return (
    <section className="card ask-card" aria-label="Ask and prepare">
      <h3>
        <Search size={16} /> Ask and prepare
      </h3>
      {status.why ? <p className="ask-why">{status.why}</p> : <Usable answer={answer} />}
    </section>
  );
}

function Usable({ answer }: { answer: (a: AssistantAnswer) => ReactNode }) {
  const kept = useSyncExternalStore(askStore.subscribe, askStore.get);
  const [q, setQ] = useState(kept.question);
  const [busy, setBusy] = useState(false);
  const [job, setJob] = useState<"" | "meeting" | "notes">("");
  const running = useRef<AbortController | null>(null);
  useEffect(() => () => running.current?.abort(), []); // leaving the page stops the work

  const run = async (question: string, start: (on: (e: AskEvent) => void, signal: AbortSignal) => Promise<void>) => {
    running.current?.abort();
    const stop = (running.current = new AbortController());
    askStore.set({ ...NOTHING_KEPT, question });
    setBusy(true);
    try {
      await start((e) => {
        if (stop.signal.aborted) return;
        if (e.type === "look") askStore.set({ looked: [...askStore.get().looked, e] });
        else if (e.type === "answer") askStore.set({ answer: e });
        else if (e.type === "steps") askStore.set({ plan: { ...e, steps: e.steps.map((s, key) => ({ ...s, key, on: true })) } });
        else if (e.type === "error") toast.error("That did not work", { description: e.message });
      }, stop.signal);
    } catch (e) {
      if (!stop.signal.aborted) toast.error("That did not work", { description: errorText(e) });
    } finally {
      if (running.current === stop) {
        running.current = null;
        setBusy(false);
      }
    }
  };
  const lookUp = (question: string) => void run(question, (on, signal) => ask.question(question, on, signal));
  const stop = () => {
    running.current?.abort();
    running.current = null;
    setBusy(false);
  };

  useEffect(() => {
    const fromMenu = () => {
      const question = askStore.take();
      if (!question) return;
      setQ(question);
      lookUp(question);
    };
    fromMenu();
    return askStore.subscribe(fromMenu);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <>
      <form
        className="ask-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (q.trim().length >= 3 && !busy) lookUp(q.trim());
        }}
      >
        <input className="input" value={q} maxLength={500} aria-label="Question to look up" placeholder="In your own words, e.g. What is still open for Friday?" onChange={(e) => setQ(e.target.value)} />
        {busy ? (
          <button type="button" className="btn sm" onClick={stop}>
            <Square /> Stop
          </button>
        ) : (
          <button type="submit" className="btn sm primary" disabled={q.trim().length < 3}>
            Look it up
          </button>
        )}
      </form>
      <div className="ask-jobs">
        <button className="filter-chip" disabled={busy} onClick={() => (setJob(""), void run("", (on, signal) => ask.prepare({ job: "week" }, on, signal)))}>
          Plan my week
        </button>
        <button className="filter-chip" disabled={busy} aria-expanded={job === "meeting"} onClick={() => setJob(job === "meeting" ? "" : "meeting")}>
          Prepare a meeting…
        </button>
        <button className="filter-chip" disabled={busy} aria-expanded={job === "notes"} onClick={() => setJob(job === "notes" ? "" : "notes")}>
          Tasks from a note…
        </button>
      </div>
      {job && <Pick job={job} busy={busy} start={(body) => (setJob(""), void run("", (on, signal) => ask.prepare(body, on, signal)))} />}
      <ul className="ask-looked" aria-label="Looked in" aria-live="polite">
        {kept.looked.map((l, i) => (
          <li key={i}>
            looked in: {l.label}, {l.found} found
          </li>
        ))}
        {busy && (
          <li>
            <Loader2 size={13} className="spin" /> the model is reading…
          </li>
        )}
      </ul>
      {kept.answer && answer(kept.answer)}
      {kept.plan && <Plan />}
      {kept.result && <Result />}
    </>
  );
}

function Pick({ job, busy, start }: { job: "meeting" | "notes"; busy: boolean; start: (body: { job: "meeting" | "notes"; meeting_id?: string; note_ids?: string[] }) => void }) {
  const { data } = useQuery({ queryKey: ["ask-choices"], queryFn: ask.choices, staleTime: 0, gcTime: 0 });
  const [id, setId] = useState("");
  if (!data) return <div className="faint">Reading the list…</div>;
  const list = job === "meeting" ? data.meetings.map((m) => ({ id: m.id, label: `${new Date(m.start_at).toLocaleString(undefined, { weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })} · ${m.title}` })) : data.notes.map((n) => ({ id: n.id, label: n.title }));
  if (!list.length) return <div className="faint">{job === "meeting" ? "No meeting in the next two weeks." : "No note yet."}</div>;
  return (
    <div className="ask-row">
      <select className="select" aria-label={job === "meeting" ? "Meeting to prepare" : "Note to read"} value={id} onChange={(e) => setId(e.target.value)}>
        <option value="">Choose…</option>
        {list.map((x) => (
          <option key={x.id} value={x.id}>
            {x.label}
          </option>
        ))}
      </select>
      <button className="btn sm primary" disabled={!id || busy} onClick={() => start(job === "meeting" ? { job, meeting_id: id } : { job, note_ids: [id] })}>
        Prepare
      </button>
    </div>
  );
}

function Plan() {
  const qc = useQueryClient();
  const plan = useSyncExternalStore(askStore.subscribe, askStore.get).plan!;
  const [busy, setBusy] = useState(false);
  const change = (key: number, what: Partial<Picked>) => askStore.set({ plan: { ...plan, steps: plan.steps.map((s) => (s.key === key ? { ...s, ...what } : s)) } });
  const ticked = plan.steps.filter((s) => s.on && s.title.trim() && (s.kind !== "day" || s.day));
  const apply = async () => {
    setBusy(true);
    try {
      const result = await ask.apply(ticked);
      askStore.set({ plan: null, result });
      void qc.invalidateQueries();
    } catch (e) {
      toast.error("Nothing was done", { description: errorText(e) });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="ask-plan" role="group" aria-label="Proposed steps">
      {plan.message && <p className="ask-why">{plan.message}</p>}
      {plan.days.length > 0 && (
        <table className="ask-load" aria-label="Load per day">
          <thead>
            <tr>
              <th>Day</th>
              <th>Now</th>
              <th>With the ticked steps</th>
              <th>Room</th>
            </tr>
          </thead>
          <tbody>
            {plan.days.map((d) => {
              const after = d.planned + ticked.filter((s) => s.day === d.day).reduce((n, s) => n + (s.minutes ?? 0), 0);
              return (
                <tr key={d.day}>
                  <td>
                    {dayName(d.day)}
                    {d.meetings > 0 && <span className="faint"> · {d.meetings} meeting{d.meetings === 1 ? "" : "s"}</span>}
                  </td>
                  <td>{formatMinutes(d.planned)}</td>
                  <td className={cx(after > d.capacity && "over")}>
                    {formatMinutes(after)}
                    {after > d.capacity && " · too full"}
                  </td>
                  <td>{formatMinutes(d.capacity)}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      <ol className="ask-steps">
        {plan.steps.map((s) => (
          <li key={s.key} className={cx(!s.on && "off")}>
            <input type="checkbox" checked={s.on} aria-label={`Do: ${s.title}`} onChange={(e) => change(s.key, { on: e.target.checked })} />
            <div className="ask-step">
              <span className="faint">{s.kind === "day" ? "Plan this task" : s.kind === "note" ? "New note" : s.position !== undefined ? "New task, tied to its line" : "New task"}</span>
              {s.kind === "day" ? <strong>{s.title}</strong> : <input className="input" aria-label="Title" value={s.title} maxLength={200} onChange={(e) => change(s.key, { title: e.target.value })} />}
              {s.kind === "note" && <textarea className="input" rows={4} aria-label="Note text" value={s.body ?? ""} maxLength={8000} onChange={(e) => change(s.key, { body: e.target.value })} />}
              {s.kind !== "note" && (
                <span className="ask-row">
                  <input type="date" className="input" aria-label={`Day for ${s.title}`} min={isoDay()} value={s.day ?? ""} onChange={(e) => change(s.key, { day: e.target.value || null })} />
                  {s.kind === "task" && (
                    <select className="select" aria-label={`Priority for ${s.title}`} value={s.priority ?? ""} onChange={(e) => change(s.key, { priority: e.target.value ? Number(e.target.value) : null })}>
                      <option value="">No priority</option>
                      {[1, 2, 3, 4].map((p) => (
                        <option key={p} value={p}>
                          P{p}
                        </option>
                      ))}
                    </select>
                  )}
                </span>
              )}
              {(s.why || s.from_note || s.minutes) && <span className="faint">{[s.why, s.from_note && `from “${s.from_note}”`, s.minutes ? formatMinutes(s.minutes) : ""].filter(Boolean).join(" · ")}</span>}
            </div>
            <button type="button" className="btn icon sm ghost" aria-label={`Leave out: ${s.title}`} title="Remove this step" onClick={() => askStore.set({ plan: { ...plan, steps: plan.steps.filter((x) => x.key !== s.key) } })}>
              <X />
            </button>
          </li>
        ))}
      </ol>
      {plan.dropped > 0 && (
        <p className="faint">
          {plan.dropped} line{plan.dropped === 1 ? "" : "s"} of the model’s reply could not be used.
        </p>
      )}
      <div className="ask-row ask-foot">
        <span className="faint">{plan.by === "app" ? "Our own order, not the model’s" : plan.model ? `Proposed by ${plan.model}` : ""} · nothing has changed yet</span>
        <button className="btn ghost sm" onClick={() => askStore.set({ plan: null, looked: [] })}>
          Discard
        </button>
        <button className="btn primary sm" disabled={busy || !ticked.length} onClick={() => void apply()}>
          Do the ticked ones ({ticked.length})
        </button>
      </div>
    </div>
  );
}

function Result() {
  const qc = useQueryClient();
  const result = useSyncExternalStore(askStore.subscribe, askStore.get).result!;
  const undo = async () => {
    try {
      const back = await ask.undo(result.undo);
      askStore.set({ result: { ...result, undo: "", ...back } });
      void qc.invalidateQueries();
    } catch (e) {
      toast.error("Could not undo", { description: errorText(e) });
    }
  };
  return (
    <div className="ask-result" role="status">
      <p>
        {result.undone === undefined ? `Done: ${result.done.length} step${result.done.length === 1 ? "" : "s"}.` : `Undone: ${result.undone} step${result.undone === 1 ? "" : "s"}.`}{" "}
        {result.undo && (
          <button className="btn sm" onClick={() => void undo()}>
            <Undo2 /> Undo
          </button>
        )}
      </p>
      {result.failed.map((f, i) => (
        <p key={i} className="ask-why">
          Not done: {f.title}. {f.why}
        </p>
      ))}
      {result.left?.map((f, i) => (
        <p key={i} className="ask-why">
          Left as it is: {f.title} ({f.why}).
        </p>
      ))}
    </div>
  );
}
