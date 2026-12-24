import { TimeField } from "./TimeField";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Pencil } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTime, usePeople, useTopics } from "../lib/queries";
import type { Meeting } from "../lib/types";
import { clockTime, cx, formatMinutes, isoDay, parseDuration, zonedInstant } from "../lib/util";
import { Dialog } from "./primitives";
import { ProjectField } from "./ProjectOptions";
import "../styles/work-growth.css";

/** Edit a meeting or call: notes and people on any meeting; title, time and length on ones you created. */
export function EditMeetingDialog({ id, open, onClose }: { id: string; open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Edit meeting" width={560}>
      {open && <EditBody id={id} onClose={onClose} />}
    </Dialog>
  );
}

function EditBody({ id, onClose }: { id: string; onClose: () => void }) {
  // read now, not from memory: the form keeps what it opens with, and the box may have been moved into a locked note
  const { data: m, isFetchedAfterMount } = useQuery({ queryKey: ["meeting", id], queryFn: () => api.meeting(id), staleTime: 0 });
  if (!m || !isFetchedAfterMount) return <div className="wg-dialog faint">Loading…</div>;
  return <EditForm m={m} onClose={onClose} />;
}

function EditForm({ m, onClose }: { m: Meeting; onClose: () => void }) {
  const qc = useQueryClient();
  const { data: knownPeople = [] } = usePeople();
  const { data: topics = [] } = useTopics();
  const own = m.source === "manual";
  const [title, setTitle] = useState(m.title);
  const [day, setDay] = useState(isoDay(new Date(m.start_at)));
  const [time, setTime] = useState(clockTime(m.start_at));
  const [duration, setDuration] = useState(formatMinutes(m.duration_minutes).replace(" ", ""));
  const [who, setWho] = useState(m.people.join(", "));
  const [topic, setTopic] = useState(m.topic ?? "");
  const [project, setProject] = useState(m.project_id ?? "");
  const [note, setNote] = useState(m.note);
  const [wasNote, setWasNote] = useState(m.note);
  const [elsewhere, setElsewhere] = useState<string | null>(null); // what the box says now, after a refused save
  const [saving, setSaving] = useState(false);
  const minutes = parseDuration(duration);

  const save = async () => {
    if (own && !title.trim()) return toast.error("Give the meeting a title");
    if (own && !minutes) return toast.error("Duration: use minutes or hours, e.g. 50, 1h20, 1.5h");
    if (own && !/^\d{1,2}:\d{2}$/.test(time)) return toast.error("Start time looks like 14:30");
    const people = who.split(",").map((p) => p.trim()).filter(Boolean);
    const changes: Parameters<typeof api.updateMeeting>[1] = { people, topic: topic.trim() || null };
    // only when chosen here: a meeting of a series goes on following the series' project
    if (project !== (m.project_id ?? "")) changes.project_id = project || null;
    // only when typed in here: text moved into a locked note elsewhere must not come back with a save
    if (note !== wasNote) Object.assign(changes, { note, base: { note: wasNote } });
    if (own) Object.assign(changes, { title: title.trim(), minutes: minutes!, start_at: zonedInstant(day, time) });
    setSaving(true);
    try {
      await api.updateMeeting(m.id, changes);
      invalidateTime(qc);
      void qc.invalidateQueries({ queryKey: ["meeting", m.id] });
      void qc.invalidateQueries({ queryKey: ["person"] });
      void qc.invalidateQueries({ queryKey: ["people-overview"] });
      toast.success("Meeting saved");
      onClose();
    } catch (e) {
      if ((e as { status?: number }).status === 409 && changes.note !== undefined) {
        const now = (await api.meeting(m.id)).note;
        setWasNote(now); // what was seen: saving again puts the typed text in its place
        setElsewhere(now);
        toast.error("The notes box was changed elsewhere", { description: "Nothing was saved. Your text is still here." });
      } else toast.error((e as Error).message);
    } finally {
      setSaving(false);
    }
  };

  return (
    <form
      className="log-call"
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
      onKeyDown={(e) => (e.metaKey || e.ctrlKey) && e.key === "Enter" && void save()}
    >
      <div className="lc-head">
        <Pencil size={18} />
        <h3>Edit meeting</h3>
      </div>
      <label className="lc-field">
        <span>Title</span>
        <input className="input" value={title} disabled={!own} onChange={(e) => setTitle(e.target.value)} />
      </label>
      {!own && <div className="faint" style={{ fontSize: "0.8571rem" }}>Title and time come from your imported calendar. You can still add people, a topic and notes.</div>}
      <div className="lc-row">
        <label className="lc-field">
          <span>Day</span>
          <input className="input" type="date" value={day} disabled={!own} onChange={(e) => setDay(e.target.value)} />
        </label>
        <label className="lc-field">
          <span>Start</span>
          <TimeField label="Start time" value={time} disabled={!own} onChange={setTime} />
        </label>
        <label className="lc-field">
          <span>Duration</span>
          <input className={cx("input", own && !minutes && duration && "invalid")} value={duration} disabled={!own} onChange={(e) => setDuration(e.target.value)} aria-label="Duration" />
        </label>
      </div>
      <label className="lc-field">
        <span>People</span>
        <input className="input" value={who} list="edit-people-list" placeholder="Names, separated by commas" onChange={(e) => setWho(e.target.value)} aria-label="People" />
        <datalist id="edit-people-list">
          {knownPeople.map((p) => (
            <option key={p.id} value={p.name} />
          ))}
        </datalist>
      </label>
      <label className="lc-field">
        <span>Topic</span>
        <input className="input" value={topic} list="edit-topic-list" onChange={(e) => setTopic(e.target.value)} aria-label="Topic" />
        <datalist id="edit-topic-list">
          {topics.map((t) => (
            <option key={t.id} value={t.name} />
          ))}
        </datalist>
      </label>
      <ProjectField value={project} onChange={setProject} />
      <label className="lc-field">
        <span>Notes</span>
        <textarea className="input" rows={5} value={note} placeholder="What was said or decided — shows on the person's page and in 1:1 prep" onChange={(e) => setNote(e.target.value)} aria-label="Notes" style={{ resize: "vertical" }} />
      </label>
      {elsewhere !== null && (
        <p role="alert" style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
          The notes box was changed elsewhere meanwhile. It now says: {elsewhere ? `“${elsewhere}”` : "nothing"}. Save again to put your text in its place.
        </p>
      )}
      <div className="lc-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={saving}>
          <Check /> Save
        </button>
      </div>
    </form>
  );
}
