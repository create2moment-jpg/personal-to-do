import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Flag } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { filterMarks, type MarkFilter, NO_FILTER } from "../../lib/markList";
import { answerLost, sayAtOnce } from "../../lib/sayAtOnce";
import { hasUnsavedText } from "../../lib/unsavedNote";
import { useUi } from "../../lib/ui-store";
import { canBeDone, MARK_KINDS, type MarkKind, MARKS } from "../editor/lineMarks";
import { askPointLine } from "../editor/reveal";
import { EmptyState } from "../primitives";
import "../../styles/open-points.css";
import "../../styles/line-marks.css";

const PAGE = 300;

/** Every marked line of the notes (B-155). */
export function LineMarkList() {
  const ui = useUi();
  const qc = useQueryClient();
  const [filter, setFilter] = useState<MarkFilter>(NO_FILTER);
  const [shown, setShown] = useState(PAGE);
  const [busy, setBusy] = useState(false);
  const working = useRef(false); // a double click comes before the next render
  // words of notes: never from memory, a note may have been locked since (the key is under "open-points", which a lock empties)
  const { data, isFetchedAfterMount, isError, refetch } = useQuery({ queryKey: ["open-points", "marks"], queryFn: api.noteMarks, staleTime: 0, refetchInterval: 10_000 });
  if (isError) return <p role="alert">The marks could not be read. <button className="btn sm" onClick={() => void refetch()}>Try again</button></p>;
  if (!isFetchedAfterMount || !data) return <p className="faint">Loading…</p>;
  if (!data.notes.length)
    return (
      <EmptyState icon={Flag} title="No marked lines">
        Mark a line of a note as important, a question, a decision or a follow up: type <code>/mark</code>, or press Alt Shift I, Q, D or U.
      </EmptyState>
    );

  const set = (change: Partial<MarkFilter>) => (setFilter((f) => ({ ...f, ...change })), setShown(PAGE));
  const settle = async (note: (typeof data.notes)[number], line: (typeof data.notes)[number]["lines"][number], kind: MarkKind, done: boolean) => {
    if (working.current || !canBeDone(kind)) return;
    if (hasUnsavedText(note.note_id)) return void toast.error("This note has text that is not saved yet", { description: "Nothing was changed. Try again in a moment." });
    working.current = true;
    setBusy(true);
    try {
      const ref = { note_id: note.note_id, position: line.position, kind: kind as "question" | "follow up" };
      const { rev } = await api.markDone({ ...ref, digest: line.digest, rev: note.rev, done });
      toast.success(done ? "Marked done" : "Open again", { description: line.text, action: { label: "Undo", onClick: () => void undo(ref, rev, !done, line.text) } });
      qc.removeQueries({ queryKey: ["note", note.note_id] }); // it opens with the new text
      void qc.invalidateQueries({ queryKey: ["notes"] });
    } catch (e) {
      toast.error((e as { status?: number }).status === 409 ? "The note changed meanwhile" : errorText(e), { description: "Nothing was written. The list was read again." });
    } finally {
      await qc.invalidateQueries({ queryKey: ["open-points"] });
      setBusy(false);
      working.current = false;
    }
  };

  // only on the text this change left behind: anything written since stays as it is
  const undo = async (ref: { note_id: string; position: number; kind: "question" | "follow up" }, rev: number, done: boolean, text: string) => {
    const said = sayAtOnce("Putting the mark back…");
    const look = { label: "Open", onClick: () => (askPointLine(ref.note_id, -ref.position - 1, text), ui.navigate("notes", ref.note_id)) };
    const again = { label: "Try again", onClick: () => void undo(ref, rev, done, text) };
    if (hasUnsavedText(ref.note_id)) return said.failed("Not undone", { description: "This note has text that is not saved yet. Nothing was changed. Try again in a moment.", action: again, cancel: look });
    const reread = () => {
      qc.removeQueries({ queryKey: ["note", ref.note_id] });
      void qc.invalidateQueries({ queryKey: ["notes"] });
    };
    let sent = false;
    try {
      const note = (await api.noteMarks()).notes.find((n) => n.note_id === ref.note_id);
      const line = note?.rev === rev ? note.lines.find((l) => l.position === ref.position) : undefined;
      if (!line) return said.failed("Not undone", { description: "The note changed meanwhile. Nothing was written.", action: look });
      sent = true;
      await api.markDone({ ...ref, digest: line.digest, rev, done });
      reread();
      said.done(done ? "Marked done again" : "Marked open again", { description: text, action: look });
    } catch (e) {
      if (sent && answerLost(e)) {
        reread();
        return said.failed("No answer came: it may have been changed back. Look at the note.", { description: text, action: look });
      }
      said.failed("Not undone", { description: `${errorText(e)} Nothing was written.`, action: again, cancel: look });
    } finally {
      void qc.invalidateQueries({ queryKey: ["open-points"] });
    }
  };

  const notes = filterMarks(data, filter);
  const people = Object.entries(data.people).sort((a, b) => a[1].localeCompare(b[1]));
  const meetings = data.notes.filter((n) => n.meeting_id);
  let left = shown;
  return (
    <div className="open-points">
      <div className="mk-tools">
        <label>
          <span className="faint">Mark</span>
          <select className="prop-select" aria-label="Mark" value={filter.kind} onChange={(e) => set({ kind: e.target.value as MarkKind | "" })}>
            <option value="">All</option>
            {MARK_KINDS.map((k) => (
              <option key={k} value={k}>
                {MARKS[k].name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="faint">Person</span>
          <select className="prop-select" aria-label="Person" value={filter.person} onChange={(e) => set({ person: e.target.value })}>
            <option value="">Anyone</option>
            {people.map(([id, name]) => (
              <option key={id} value={id}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="faint">Meeting</span>
          <select className="prop-select" aria-label="Meeting" value={filter.meeting} onChange={(e) => set({ meeting: e.target.value })}>
            <option value="">Any note</option>
            <option value="*">Any meeting</option>
            {meetings.map((n) => (
              <option key={n.meeting_id} value={n.meeting_id!}>
                {n.meeting}, {n.date}
              </option>
            ))}
          </select>
        </label>
        <label>
          <span className="faint">From</span>
          <input className="input" type="date" aria-label="From date" value={filter.from} onChange={(e) => set({ from: e.target.value })} />
        </label>
        <label>
          <span className="faint">To</span>
          <input className="input" type="date" aria-label="To date" value={filter.to} onChange={(e) => set({ to: e.target.value })} />
        </label>
        <label>
          <input type="checkbox" checked={filter.done} onChange={(e) => set({ done: e.target.checked })} />
          <span>Show done</span>
        </label>
      </div>
      {!notes.length && <p className="faint">No marked line matches.</p>}
      {notes.map((n) => {
        if (left <= 0) return null;
        const lines = n.lines.slice(0, left);
        left -= lines.length;
        return (
          <section key={n.note_id} className="op-group">
            <h3>
              <button className="link-btn" onClick={() => ui.navigate("notes", n.note_id)}>
                {n.title}
              </button>
            </h3>
            <ul>
              {lines.map((line) => (
                <li key={line.position} className={line.marks.every((m) => m.done) ? "mk-line settled" : "mk-line"}>
                  <span className="mk-marks">
                    {line.marks.map((m) => {
                      const kind = m.kind as MarkKind;
                      const word = `${MARKS[kind].name}${m.done ? ", done" : ""}`;
                      const cls = `lm-sign lm-${kind.replace(" ", "-")}${m.done ? " lm-done" : ""}`;
                      const face = (
                        <>
                          <span aria-hidden="true">{m.done ? "✓" : MARKS[kind].sign}</span>
                          <span className="sr-only">{word}</span>
                        </>
                      );
                      return canBeDone(kind) ? (
                        <button key={m.kind} type="button" className={cls} disabled={busy} aria-pressed={m.done} title={`${word}. Click to ${m.done ? "open it again" : "say it is done"}.`} onClick={() => void settle(n, line, kind, !m.done)}>
                          {face}
                        </button>
                      ) : (
                        <span key={m.kind} className={cls} title={word}>
                          {face}
                        </span>
                      );
                    })}
                  </span>
                  <div className="op-line">
                    <button className="link-btn op-text" title="Open the note at this line" onClick={() => (askPointLine(n.note_id, -line.position - 1, line.text), ui.navigate("notes", n.note_id))}>
                      {line.text}
                    </button>
                    <span className="faint op-where">{[line.heading, ...line.people.map((p) => data.people[p]), n.date].filter(Boolean).join(" · ")}</span>
                  </div>
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      {notes.reduce((n, x) => n + x.lines.length, 0) > shown && (
        <button className="btn sm" onClick={() => setShown(shown + PAGE)}>
          Show more
        </button>
      )}
    </div>
  );
}
