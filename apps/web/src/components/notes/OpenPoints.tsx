import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ListPlus, ListTodo } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { OpenPoints as OpenPointsData, PointTask } from "../../lib/types";
import { askPointLine } from "../editor/reveal";
import { errorText } from "../../lib/errors";
import { groupPoints, isOld, matching, type GroupBy, type Line } from "../../lib/openPoints";
import { invalidateTasks } from "../../lib/queries";
import { hasUnsavedText } from "../../lib/unsavedNote";
import { useUi } from "../../lib/ui-store";
import { EmptyState } from "../primitives";
import "../../styles/open-points.css";

const PAGE = 200;

/**
 * Every unticked checklist line of the notes (B-121). With `person`: only theirs, on their page. With `meeting` (a meeting's
 * note): those of the notes of earlier meetings, above its text (B-119).
 */
export function OpenPoints({ person, meeting }: { person?: string; meeting?: string }) {
  const narrow = !!(person || meeting);
  const ui = useUi();
  const qc = useQueryClient();
  const [by, setBy] = useState<GroupBy>("note");
  const [text, setText] = useState("");
  const [shown, setShown] = useState(PAGE);
  const [older, setOlder] = useState(false);
  const [busy, setBusy] = useState<string | null>(null);
  const working = useRef(false); // set at once: a double click comes before the next render
  // words of notes: never from memory, a note may have been locked since
  const { data, isFetchedAfterMount, isError, refetch } = useQuery({
    queryKey: meeting ? ["open-points", "meeting", meeting] : ["open-points", person ?? ""],
    queryFn: async () => (meeting ? await api.meetingPage(meeting) : await api.openPoints(person)),
    select: (d): OpenPointsData => (!d ? { notes: [], people: {}, projects: {} } : "last_time" in d ? d.last_time : d),
    staleTime: 0,
    refetchInterval: 10_000,
  });
  if (isError) return <p role="alert">The open points could not be read. <button className="btn sm" onClick={() => void refetch()}>Try again</button></p>;
  if (!isFetchedAfterMount || !data) return <p className="faint">Loading…</p>;

  const reread = () => void qc.invalidateQueries({ queryKey: ["open-points"] });
  /** One change from the list, never while the note has text that is not saved yet. */
  const act = async (line: Line, what: () => Promise<unknown>) => {
    if (working.current) return;
    if (hasUnsavedText(line.note.note_id)) {
      reread();
      return void toast.error("This note has text that is not saved yet", { description: "Nothing was changed. Open the note, or try again in a moment." });
    }
    working.current = true;
    setBusy(line.key);
    try {
      await what();
      qc.removeQueries({ queryKey: ["note", line.note.note_id] }); // it opens with the new text
      void qc.invalidateQueries({ queryKey: ["notes"] });
    } catch (e) {
      toast.error((e as { status?: number }).status === 409 ? "The note changed meanwhile" : errorText(e), { description: "Nothing was written. The list was read again." });
    } finally {
      await qc.invalidateQueries({ queryKey: ["open-points"] });
      setBusy(null);
      working.current = false;
    }
  };
  const ref = (l: Line) => ({ note_id: l.note.note_id, position: l.point.position, digest: l.point.digest, rev: l.note.rev });
  const open = (l: Line) => {
    askPointLine(l.note.note_id, l.point.position, l.point.text);
    ui.navigate("notes", l.note.note_id);
  };
  const tick = (l: Line) => {
    const task = l.point.task;
    if (!task) return void act(l, () => api.tickPoint(ref(l)).then(() => toast.success("Ticked", { description: l.point.text, action: { label: "Open note", onClick: () => open(l) } })));
    // a tied line: the task is the truth, the note is not written
    const before = task.scheduled_date ? "planned" : "backlog";
    const move = (status: "done" | "planned" | "backlog") => api.moveTask(task.task_id, { status }).then(() => (invalidateTasks(qc), reread()));
    return void act(l, () => move("done").then(() => toast.success("Completed", { description: task.title, action: { label: "Undo", onClick: () => void move(before).catch((e: Error) => toast.error(e.message)) } })));
  };
  const make = (l: Line) =>
    void act(l, async () => {
      const made = await api.taskForPoint(ref(l));
      invalidateTasks(qc);
      const name = made.title.length > 60 ? `${made.title.slice(0, 59)}…` : made.title;
      const show = { label: "Open", onClick: () => ui.openTask(made.task_id) };
      if (made.was === "kept") return void toast.success(`This line has its task: ${name}`, { description: "A link to a deleted task was taken off it.", action: show });
      const said = { new: "It is tied to this line.", trash: "The line’s old task is in the trash, so the line is tied to a new one.", purged: "The line’s old task was deleted for good, so the line is tied to a new one." };
      toast.success(`Task made: ${name}`, { description: said[made.was], action: { label: "Undo", onClick: () => void unmake(l, made).catch((e: Error) => toast.error(errorText(e))) }, cancel: show });
    });
  const unmake = async (l: Line, made: PointTask) => {
    const note = l.note.note_id;
    if (hasUnsavedText(note)) return void toast.error("This note has text that is not saved yet", { description: "Nothing was taken back. Try again in a moment." });
    await api.undoTaskForPoint({ note_id: note, task_id: made.task_id, rev: made.rev, version: made.version });
    invalidateTasks(qc);
    qc.removeQueries({ queryKey: ["note", note] });
    void qc.invalidateQueries({ queryKey: ["notes"] });
    reread();
  };

  const notes = matching(data, text);
  const recent = notes.filter((n) => !isOld(n.updated_at));
  const old = notes.filter((n) => isOld(n.updated_at));
  const count = (list: typeof notes) => list.reduce((n, x) => n + x.points.length, 0);
  let left = shown;
  const groups = (list: typeof notes) =>
    groupPoints(data, list, narrow ? "note" : by).map((g) => {
      if (left <= 0) return null;
      const lines = g.lines.slice(0, left);
      left -= lines.length;
      return (
        <section key={g.key} className="op-group">
          <h3>
            {g.noteId ? (
              <button className="link-btn" onClick={() => ui.navigate("notes", g.noteId)}>
                {g.name}
              </button>
            ) : (
              g.name
            )}
          </h3>
          <ul>
            {lines.map((l) => (
              <li key={l.key}>
                <input type="checkbox" checked={busy === l.key} disabled={busy !== null} aria-label={`Tick: ${l.point.text}`} onChange={() => tick(l)} />
                <div className="op-line">
                  <button className="link-btn op-text" title="Open the note" onClick={() => open(l)}>
                    {l.point.text}
                  </button>
                  <span className="faint op-where">{[g.noteId ? "" : l.note.title, l.point.heading].filter(Boolean).join(" · ")}</span>
                </div>
                {l.point.task ? (
                  <button className="chip op-task" title={`Open the task “${l.point.task.title}”`} onClick={() => ui.openTask(l.point.task!.task_id)}>
                    task
                  </button>
                ) : (
                  <button className="btn icon sm ghost" disabled={busy !== null} aria-label={`Make a task: ${l.point.text}`} title="Make a task" onClick={() => make(l)}>
                    <ListPlus />
                  </button>
                )}
              </li>
            ))}
          </ul>
        </section>
      );
    });

  const total = count(data.notes);
  if (!total) return narrow ? <p className="faint">No open points.</p> : <EmptyState icon={ListTodo} title="No open points">Unticked checklist lines of your notes are listed here. Type <code>[ ]</code> in a note to start one.</EmptyState>;
  const recentCount = count(recent);
  const recentGroups = groups(recent);
  const oldGroups = older ? groups(old) : null;
  const visible = recentCount + (older ? count(old) : 0);
  return (
    <div className="open-points">
      {!narrow && (
        <div className="op-tools">
          <input className="input" type="search" value={text} placeholder="Filter" aria-label="Filter open points" onChange={(e) => (setText(e.target.value), setShown(PAGE))} />
          <label>
            <span className="faint">Group by </span>
            <select className="prop-select" value={by} aria-label="Group by" onChange={(e) => (setBy(e.target.value as GroupBy), setShown(PAGE))}>
              <option value="note">Note</option>
              <option value="person">Person</option>
              <option value="project">Project</option>
            </select>
          </label>
        </div>
      )}
      {!count(notes) && <p className="faint">Nothing matches “{text}”.</p>}
      {recentGroups}
      {old.length > 0 && (
        <>
          <button className="btn sm ghost op-older" aria-expanded={older} onClick={() => setOlder(!older)}>
            Older than 90 days ({count(old)})
          </button>
          {oldGroups}
        </>
      )}
      {visible > shown && (
        <button className="btn sm" onClick={() => setShown(shown + 500)}>
          Show more
        </button>
      )}
    </div>
  );
}
