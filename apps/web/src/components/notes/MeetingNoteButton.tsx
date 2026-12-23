import { useQueryClient } from "@tanstack/react-query";
import { NotebookPen } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { invalidateTime } from "../../lib/queries";
import type { Meeting } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { cx } from "../../lib/util";
import { Dialog } from "../primitives";
import "../../styles/open-points.css";

/** "Open note" on a meeting (B-119): the meeting's one note, made on the first click. With a note it is the sign for it. */
export function MeetingNoteButton({ m }: { m: Meeting }) {
  const ui = useUi();
  const qc = useQueryClient();
  const [asking, setAsking] = useState(false);
  const working = useRef(false);
  const open = async (deleted?: "restore" | "new") => {
    if (working.current) return;
    working.current = true;
    try {
      const made = await api.openMeetingNote(m.id, deleted);
      setAsking(made.deleted);
      if (made.deleted) return;
      invalidateTime(qc);
      void qc.invalidateQueries({ queryKey: ["notes"] });
      void qc.invalidateQueries({ queryKey: ["note-titles"] });
      ui.navigate("notes", made.note_id);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      working.current = false;
    }
  };
  const label = `${m.note_id ? "Open note" : "Write a note"}: ${m.title}`;
  return (
    <>
      <button type="button" className={cx("btn icon sm ghost m-note-btn", m.note_id && "has")} aria-label={label} title={m.note_id ? "Open the note" : "Write a note"} onClick={() => void open()}>
        <NotebookPen />
      </button>
      <Dialog open={asking} onClose={() => setAsking(false)} label="The note was deleted" width={420}>
        <div className="log-call">
          <h3>The note was deleted</h3>
          <p>The note of “{m.title}” is in the trash.</p>
          <div className="lc-foot">
            <button type="button" className="btn ghost" onClick={() => setAsking(false)}>
              Cancel
            </button>
            <button type="button" className="btn" onClick={() => void open("new")}>
              Make a new one
            </button>
            <button type="button" className="btn primary" onClick={() => void open("restore")}>
              Restore it
            </button>
          </div>
        </div>
      </Dialog>
    </>
  );
}
