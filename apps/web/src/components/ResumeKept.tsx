import { useEffect, useRef } from "react";
import { resumeAdds } from "../lib/addsUnderWay";
import { api } from "../lib/api";
import { type Kept, orphans, setWorkspace } from "../lib/captureKept";
import { hidden, offer, onOpenNote } from "../lib/lineQueue";
import { lineNoteLocked, noteOfLine, putLineAway } from "../lib/lockedCopy";
import { useUi } from "../lib/ui-store";
import { resumeKept } from "../lib/keptFields";

/**
 * Text an earlier visit could not save is sent once the app is up; a quick add goes back into its row, and what quick
 * capture had on its way is offered again.
 */
const resume = () => void Promise.all([resumeKept(), resumeAdds()]);

export function ResumeKept() {
  const { openCapture, navigate } = useUi();
  const open = useRef(openCapture);
  open.current = openCapture;
  useEffect(() => onOpenNote((id) => navigate("notes", id)), [navigate]);
  useEffect(() => {
    const show = async (line: Kept) => {
      // a line for a note: asked about by its key first, and its note looked at before any of its words are shown
      if (line.note) {
        if ((await putLineAway(line, null)).state !== "waiting") return;
        const id = await noteOfLine(line);
        const lock = await api.lockStatus();
        if (id && (await lineNoteLocked(id, lock.locked_notes ?? []))) {
          const away = async () => void (await putLineAway(line, id));
          return lock.unlocked ? away() : hidden(line, away);
        }
      }
      offer(line, `${line.refused ? "It was not saved" : "It may not have been saved"}: “${line.text.slice(0, 200)}”`, () => open.current(line.text));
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
