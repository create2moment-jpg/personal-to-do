/** The sign of a voice note: time, level, Pause, the words as they come, and what to do when it did not work. */
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { useLockStatus, requestUnlock } from "../../lib/lock";
import { discardNote, NOTE_SECONDS, noteIsShut, pauseNote, resumeNote, retryNote, setKeep, stopNote, takeWhatThereIs, type VoiceNote, wordsOf } from "../../lib/voice/note";
import { clock, Level } from "./VoiceSign";

export function VoiceNoteSign({ n }: { n: VoiceNote }) {
  const [sure, setSure] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  useLockStatus(); // drawn again when the lock opens or closes
  const shut = noteIsShut();
  const words = shut ? "" : wordsOf(n.parts);
  const recording = n.at === "recording" || n.at === "paused";
  useEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [words]);
  useEffect(() => setSure(false), [n.at]);
  const download = () => {
    const a = document.createElement("a");
    a.href = URL.createObjectURL(n.sound!);
    a.download = `voice-note.${n.sound!.type === "audio/wav" ? "wav" : "webm"}`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  };
  // over something locked, with the lock closed: no words, no sound, nothing to copy
  if (shut && !(n.at === "recording" || n.at === "paused"))
    return (
      <div className="speak-panel voice-sign voice-note" data-voice-control="" data-at={n.at} role="group" aria-label="Voice note">
        <div className="speak-row voice-note-buttons">
          <span>A voice note is waiting</span>
          <button type="button" className="btn sm primary vn-more" onClick={() => void requestUnlock("A voice note is waiting for it.")}>
            Unlock
          </button>
        </div>
      </div>
    );
  // ten minutes of talking are not thrown away by one press
  const discard = () => (n.at === "starting" || sure || (recording && n.seconds < 5) ? discardNote() : setSure(true));
  return (
    <div className="speak-panel voice-sign voice-note" data-voice-control="" data-at={n.at} role="group" aria-label="Voice note">
      <div className="speak-row">
        {n.at === "recording" ? <i className="speak-dot" aria-hidden /> : n.at === "working" || n.at === "saving" || n.at === "starting" ? <Loader2 className="spin" aria-hidden /> : null}
        <span>
          Voice note:{" "}
          {recording ? (
            <>
              {n.at === "paused" ? "paused" : "recording"}{" "}
              <span className="tnum" aria-hidden>{`${clock(n.seconds)} of ${clock(NOTE_SECONDS)}`}</span>
              {n.at === "recording" && <Level stream={n.stream} />}
            </>
          ) : n.at === "working" ? (
            "turning it into words…"
          ) : n.at === "saving" ? (
            "saving…"
          ) : n.at === "starting" ? (
            "waiting for the microphone…"
          ) : (
            "not saved"
          )}
        </span>
      </div>
      {words && (
        <div ref={box} className="voice-words vn-more" tabIndex={0} aria-label="Words so far">
          {n.parts.map((p, i) => (
            <span key={i}>
              {p.words} {p.missed && <mark>[not understood]</mark>}{" "}
            </span>
          ))}
        </div>
      )}
      {n.at === "failed" && (
        <p role="alert" className="vn-more">
          {n.why} The recording is kept until this page is closed.
        </p>
      )}
      {!shut && n.at !== "saving" && n.at !== "starting" && (
        <label className="voice-keep vn-more">
          <input type="checkbox" checked={n.keep} onChange={(e) => setKeep(e.target.checked)} /> Keep the recording with the note
        </label>
      )}
      <div className="speak-row voice-note-buttons">
        <span />
        {!shut && (
          <button type="button" className="btn sm ghost vn-more" onClick={discard}>
            {sure ? "Really discard?" : n.at === "starting" ? "Cancel" : "Discard"}
          </button>
        )}
        {recording && (
          <>
            <button type="button" className="btn sm" onClick={n.at === "paused" ? resumeNote : pauseNote}>
              {n.at === "paused" ? "Resume" : "Pause"}
            </button>
            <button type="button" className="btn sm primary" onClick={stopNote}>
              Stop
            </button>
          </>
        )}
        {(n.at === "working" || n.at === "failed") && n.sound && (
          <button type="button" className="btn sm ghost vn-more" onClick={download}>
            Save recording
          </button>
        )}
        {n.at === "failed" && (
          <>
            {words && (
              <button type="button" className="btn sm ghost vn-more" onClick={() => void navigator.clipboard.writeText(words).then(() => toast("Copied"), () => toast.error("Could not copy"))}>
                Copy words
              </button>
            )}
            {words && !n.heard && (
              <button type="button" className="btn sm vn-more" onClick={takeWhatThereIs}>
                Make a note of these
              </button>
            )}
            <button type="button" className="btn sm primary vn-more" onClick={retryNote}>
              Try again
            </button>
          </>
        )}
      </div>
    </div>
  );
}
