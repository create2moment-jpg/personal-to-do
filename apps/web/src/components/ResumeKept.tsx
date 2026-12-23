import { useEffect, useRef } from "react";
import { toast } from "sonner";
import { resumeAdds } from "../lib/addsUnderWay";
import { api } from "../lib/api";
import { type Kept, orphans, setWorkspace } from "../lib/captureKept";
import { hidden, offer } from "../lib/lineQueue";
import { noteOfLine, putLineAway } from "../lib/lockedCopy";
import { useUi } from "../lib/ui-store";
import { resumeKept } from "../lib/keptFields";

/**
 * Text an earlier visit could not save is sent once the app is up; a quick add goes back into its row, and what quick
 * capture had on its way is offered again.
 */
const resume = () => void Promise.all([resumeKept(), resumeAdds()]);

export function ResumeKept() {
  const { openCapture } = useUi();
  const open = useRef(openCapture);
  open.current = openCapture;
  useEffect(() => {
    const show = async (line: Kept) => {
      // a line for a note: the note is looked at before any of its words are shown
      if (line.note) {
        const id = await noteOfLine(line);
        const lock = await api.lockStatus();
        if (id && lock.locked_notes?.includes(id)) {
          const away = async () => {
            await putLineAway(line, id);
            toast.info("A line for a locked note was kept as a locked copy");
          };
          return lock.unlocked ? away() : hidden(line, away);
        }
      }
      offer(line, `It may not have been saved: “${line.text.slice(0, 200)}”`, () => open.current(line.text));
    };
    const all = () => {
      resume();
      void api.health().then(async (health) => {
        setWorkspace(health.workspace ?? "");
        // a line that cannot be looked at now stays stored, and is offered at a later start
        for (const line of await orphans()) await show(line).catch(() => undefined);
      }, () => undefined);
    };
    all();
    // once more: the page before a reload may not have been gone yet
    const again = setTimeout(all, 5000);
    return () => clearTimeout(again);
  }, []);
  return null;
}
