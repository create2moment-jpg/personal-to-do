/** The one sign of speaking: waiting, recording, making words, words to check, failed. */
import { Loader2 } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { MAX_SECONDS } from "../../lib/speaking";
import { again, change, drop, type Spoken, stop, targetOf } from "../../lib/voice/controller";

export const clock = (s: number) => `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
const stillness = () => document.documentElement.dataset.motion === "reduced" || (document.documentElement.dataset.motion !== "full" && window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/** How loud it is: the sign that the microphone hears something. It stands still where motion is reduced. */
export function Level({ stream }: { stream?: MediaStream }) {
  const bar = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!stream || typeof AudioContext === "undefined" || stillness()) return;
    let context: AudioContext | undefined;
    let timer: ReturnType<typeof setInterval> | undefined;
    try {
      context = new AudioContext();
      const analyser = context.createAnalyser();
      analyser.fftSize = 512;
      context.createMediaStreamSource(stream).connect(analyser);
      const data = new Uint8Array(analyser.fftSize);
      timer = setInterval(() => {
        analyser.getByteTimeDomainData(data);
        let sum = 0;
        for (const v of data) sum += (v - 128) ** 2;
        bar.current?.style.setProperty("width", `${Math.round(Math.min(1, Math.sqrt(sum / data.length) / 40) * 100)}%`);
      }, 100);
    } catch {
      /* no level then: the time still runs */
    }
    return () => {
      clearInterval(timer);
      void context?.close();
    };
  }, [stream]);
  return (
    <span className="speak-level" aria-hidden>
      <i ref={bar} />
    </span>
  );
}

/** What was said, to correct and accept. It takes the focus only where nobody went elsewhere meanwhile. */
function Words({ s, text, onAccept, onDiscard }: { s: Spoken; text: string; onAccept: () => void; onDiscard: () => void }) {
  const [focus] = useState(() => !s.back && !s.moved && (s.caret === undefined || (targetOf(s.owner)?.caret?.() ?? s.caret) === s.caret));
  return (
    <>
      <textarea
        className="speak-words"
        spellCheck={false} // what was heard is not sent anywhere to be checked
        aria-label="What was heard: correct it, then Enter"
        autoFocus={focus} // come back to: what you type next is for the text
        rows={Math.min(6, Math.max(2, Math.ceil(text.length / 40)))}
        value={text}
        onChange={(e) => change(s, e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
          e.preventDefault();
          e.stopPropagation();
          onAccept();
        }}
      />
      <div className="speak-row">
        <span className="faint">{s.back ? "You said this before you left. Click where it should go, then Insert." : s.moved ? "The cursor moved. Click where it should go, then Insert." : "Heard on this computer. Nothing is in yet."}</span>
        <button type="button" className="btn sm ghost" onClick={onDiscard}>
          Discard
        </button>
        <button type="button" className="btn sm primary" onClick={onAccept}>
          Insert
        </button>
      </div>
    </>
  );
}

export function VoiceSign({ s, inDialog }: { s: Spoken; inDialog: boolean }) {
  const { phase } = s;
  const discard = () => drop(s);
  const accept = () => {
    if (phase.at !== "proposal") return;
    const words = phase.text.trim();
    if (!words) return discard();
    const target = targetOf(s.owner);
    if (target?.insert(words)) discard();
    else toast.error("It could not be put there; the words are still here");
  };
  return (
    <div
      className={`speak-panel voice-sign${inDialog ? " in-dialog" : ""}`}
      data-voice-control=""
      data-at={phase.at}
      role="group"
      aria-label="Speaking"
      // buttons do not take the cursor out of the text the words are for
      onMouseDown={(e) => !(e.target instanceof HTMLTextAreaElement) && e.preventDefault()}
    >
      {phase.at === "proposal" ? (
        <Words s={s} text={phase.text} onAccept={accept} onDiscard={discard} />
      ) : phase.at === "failed" ? (
        <div className="speak-row" role="alert">
          <span>That was not turned into text: {phase.why} The recording is kept until this page is closed.</span>
          <button type="button" className="btn sm ghost" onClick={discard}>
            Discard
          </button>
          <button type="button" className="btn sm primary" onClick={() => void again(s)}>
            Try again
          </button>
        </div>
      ) : (
        <div className="speak-row">
          {phase.at === "recording" ? <i className="speak-dot" aria-hidden /> : <Loader2 className="spin" aria-hidden />}
          <span>
            {phase.at === "recording" ? (
              <>
                Recording <span className="tnum" aria-hidden>{`${clock(phase.seconds)} of ${clock(MAX_SECONDS)}`}</span>
                <Level stream={s.stream} />
              </>
            ) : phase.at === "working" ? (
              "Turning it into words…"
            ) : (
              "Waiting for the microphone…"
            )}
          </span>
          <button type="button" className="btn sm ghost" onClick={discard}>
            Cancel
          </button>
          {phase.at === "recording" && (
            <button type="button" className="btn sm primary" onClick={() => stop(s)}>
              Stop
            </button>
          )}
        </div>
      )}
    </div>
  );
}
