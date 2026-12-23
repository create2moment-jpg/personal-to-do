import { useQuery } from "@tanstack/react-query";
import { ChevronRight } from "lucide-react";
import { useState } from "react";
import { api } from "../../lib/api";
import { clockTime, cx } from "../../lib/util";
import { OpenPoints } from "./OpenPoints";

const FOLDED = "ppos.meeting.lastTime.folded";

/** Above the text of a meeting's note (B-119): which meeting, and what earlier ones left open. Never part of the text. */
export function MeetingPanel({ noteId }: { noteId: string }) {
  const [folded, setFolded] = useState(() => localStorage.getItem(FOLDED) === "1");
  // words of other notes: never from memory, one may have been locked since
  const { data, isFetchedAfterMount } = useQuery({ queryKey: ["open-points", "meeting", noteId], queryFn: () => api.meetingPage(noteId), staleTime: 0 });
  if (!data || !isFetchedAfterMount) return null;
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
