import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronRight, ClipboardList, FileText } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { keys } from "../../lib/queries";
import { hasUnsavedText } from "../../lib/unsavedNote";
import { openPrepare } from "../../lib/prepareStore";
import { clockTime, cx } from "../../lib/util";
import type { Minutes, Note } from "../../lib/types";
import { MinutesDialog } from "./MinutesDialog";
import { OpenPoints } from "./OpenPoints";

const FOLDED = "ppos.meeting.lastTime.folded";

/** Above the text of a meeting's note (B-119): which meeting, and what earlier ones left open. Never part of the text. */
export function MeetingPanel({ noteId, note }: { noteId: string; note?: Note }) {
  const [minutes, setMinutes] = useState<Minutes | null>(null);
  const [writing, setWriting] = useState(false);
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === "1");
  // words of other notes: never from memory, one may have been locked since
  const { data, isFetchedAfterMount } = useQuery({ queryKey: ["open-points", "meeting", noteId], queryFn: () => api.meetingPage(noteId), staleTime: 0 });
  const qc = useQueryClient();
  if (!data || !isFetchedAfterMount) return null;
  const takeBox = async () => {
    if (hasUnsavedText(noteId)) return void toast.error("This note has text that is not saved yet", { description: "Nothing was moved. Try again in a moment." });
    try {
      await api.takeMeetingBox(noteId);
      qc.removeQueries({ queryKey: ["meeting", data.meeting_id] }); // "Edit meeting" must not open with the old text
      await qc.invalidateQueries({ queryKey: keys.note(noteId) });
      for (const k of ["open-points", "meetings", "today", "week"]) void qc.invalidateQueries({ queryKey: [k] });
      toast.success("Moved into the note");
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  // from what is saved: with text still on its way the minutes would miss it
  const makeMinutes = async () => {
    if (hasUnsavedText(noteId)) return void toast.error("This note has text that is not saved yet", { description: "Try again in a moment." });
    try {
      const made = await api.minutes(noteId);
      if (!made) return void toast.error("This note has no meeting any more");
      setMinutes(made);
      setWriting(true);
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const day = new Date(data.start_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short", year: "numeric" });
  const open = data.last_time.notes.reduce((n, x) => n + x.points.length, 0);
  const fold = () => {
    localStorage.setItem(FOLDED, folded ? "0" : "1");
    setFolded(!folded);
  };
  return (
    <section className="meeting-panel" aria-label="Meeting">
      <p className="faint">
        {[data.title, `${day}${data.all_day ? "" : `, ${clockTime(data.start_at)}`}`, data.people.join(", ")].filter(Boolean).join(" · ")}
      </p>
      <button type="button" className="btn sm" onClick={() => openPrepare({ meetingId: data.meeting_id })}>
        <ClipboardList /> Prepare
      </button>
      {note && !note.locked && (
        <>
          <button type="button" className="btn sm" onClick={() => void makeMinutes()}>
            <FileText /> Minutes
          </button>
          <MinutesDialog open={writing} onClose={() => setWriting(false)} noteId={noteId} note={note} minutes={minutes} />
        </>
      )}
      {data.box_unlocked && (
        <p className="mp-box">
          The meeting’s small notes box is not locked.{" "}
          <button type="button" className="btn sm" onClick={() => void takeBox()}>
            Move its text into the note
          </button>
        </p>
      )}
      {open > 0 && (
        <>
          <button type="button" className="link-btn mp-fold" aria-expanded={!folded} onClick={fold}>
            <ChevronRight className={cx(!folded && "open")} /> Open from last time ({open})
          </button>
          {!folded && <OpenPoints meeting={noteId} />}
        </>
      )}
    </section>
  );
}
