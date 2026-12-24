/** Words said for a note, board or pad that was deleted meanwhile, or a field that was closed: read them, copy them, or put them into a new note. */
import { useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { useLockStatus } from "../lib/lock";
import { stillCounts } from "../lib/lockOrder";
import { randomId } from "../lib/noteSaver";
import { again, APART, change, drop, leave, onSpoken, spokenChanges, spokenOf } from "../lib/voice/controller";
import { useUi } from "../lib/ui-store";
import { Dialog } from "./primitives";
import "../styles/speak.css";

function useLeft() {
  useSyncExternalStore(onSpoken, spokenChanges);
  const lock = useLockStatus().data;
  const s = spokenOf(APART);
  return s && !(s.place.locked && lock && !(lock.unlocked && stillCounts(lock))) ? s : undefined;
}

export function SpokenLeft() {
  const s = useLeft();
  // closed without a choice: they are still kept, and the message says so again
  return (
    <Dialog open={!!s} onClose={() => s && leave(s.place.key, APART)} label="What you said" width={520}>
      <Left />
    </Dialog>
  );
}

function Left() {
  const s = useLeft(); // asked here too: a box on its way out holds no words
  const ui = useUi();
  const qc = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState("");
  const sent = useRef({ text: "", key: "" }); // the same key when an answer was lost, so no second note
  if (!s) return null;
  const { phase, place } = s;
  const text = phase.at === "proposal" ? phase.text.trim() : "";

  const makeNote = async () => {
    setBusy(true);
    setFailed("");
    if (sent.current.text !== text) sent.current = { text, key: randomId() };
    try {
      const made = await api.createNote({ title: "What I said", kind: "general", body: text, client_key: sent.current.key, ...(place.locked ? { locked: true } : {}) });
      drop(s);
      void qc.invalidateQueries({ queryKey: ["notes"] });
      toast.success(place.locked ? "Locked note made" : "Note made", { action: { label: "Open", onClick: () => ui.navigate("notes", made.id) } });
    } catch (e) {
      setFailed(`No note was made: ${errorText(e)} The words are still here.`);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="speak-left">
      <p>
        {place.field ? "The field you said this for is not on screen any more." : `The ${place.noteId ? "note" : place.boardId ? "board" : "pad"} you said this for was deleted.`}
        {place.locked && " It was locked, so a new note is locked too."}
      </p>
      {phase.at === "proposal" ? (
        <>
          <textarea className="speak-words" data-autofocus aria-label="What you said" rows={5} value={phase.text} disabled={busy} onChange={(e) => change(s, e.target.value)} />
          {failed && <p role="alert">{failed}</p>}
          <div className="speak-row">
            <span />
            <button type="button" className="btn sm ghost" disabled={busy} onClick={() => drop(s)}>
              Discard
            </button>
            <button type="button" className="btn sm" disabled={!text} onClick={() => void navigator.clipboard.writeText(text).then(() => toast("Copied"), () => toast.error("Could not copy"))}>
              Copy
            </button>
            <button type="button" className="btn sm primary" disabled={busy || !text} onClick={() => void makeNote()}>
              {place.locked ? "Make a locked note" : "Make a note"}
            </button>
          </div>
        </>
      ) : phase.at === "failed" ? (
        <div className="speak-row" role="alert">
          <span>That was not turned into text: {phase.why}</span>
          <button type="button" className="btn sm ghost" onClick={() => drop(s)}>
            Discard
          </button>
          <button type="button" className="btn sm primary" onClick={() => void again(s)}>
            Try again
          </button>
        </div>
      ) : (
        <div className="speak-row" role="status">
          <Loader2 className="spin" size={14} />
          <span>Turning it into words…</span>
        </div>
      )}
    </div>
  );
}
