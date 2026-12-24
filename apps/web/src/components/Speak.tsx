import { useQuery } from "@tanstack/react-query";
import { Loader2, Mic, Square } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useLockStatus } from "../lib/lock";
import { stillCounts } from "../lib/lockOrder";
import { endsHold, HOLD_KEYS, isHoldKey, MAX_SECONDS, onEscape } from "../lib/speaking";
import { again, change, claim, drop, leave, onSpoken, type Place, spokenChanges, spokenFor, start, stop } from "../lib/spoken";
import "../styles/speak.css";

export interface SpeakAsk {
  /** The hold keys work while the focus is inside this. */
  scope: RefObject<HTMLElement>;
  /** Put the accepted words where the cursor is, as typing would. False: it could not, keep them. */
  insert: (text: string) => boolean;
  /** What the words are for. Another key: what was not accepted waits for the old one. */
  for: Place;
  /** Where to show the panel, for a place that has a cursor. */
  place?: () => CSSProperties | undefined;
}

export const useSpeechStatus = () => useQuery({ queryKey: ["speech"], queryFn: api.speechStatus, staleTime: 30_000 });

const DOT = "\u{1F534} ";

/** A microphone button and what goes with it: recording, waiting, and the words to accept. */
export function useSpeak({ scope, insert, for: target, place }: SpeakAsk): { button: ReactNode; panel: ReactNode; busy: boolean } {
  const { data: status } = useSpeechStatus();
  const lock = useLockStatus().data;
  const on = !!status?.enabled && !!status.available;
  const [me] = useState(() => Symbol("speak"));
  const version = useSyncExternalStore(onSpoken, spokenChanges);
  const { key } = target;
  const found = spokenFor(key);
  const mine = found?.owner === me ? found : undefined;
  const [at, setAt] = useState<CSSProperties>();

  const begin = (held: boolean) => {
    if (!on) return;
    setAt(place?.());
    void start(target, me, held);
  };
  const end = () => mine && stop(mine);

  // the newest of these, for listeners that are set up once
  const now = useRef({ begin, end, mine, target, place });
  now.current = { begin, end, mine, target, place };

  useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => {
      if (!isHoldKey(e) || !scope.current?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) now.current.begin(true);
    };
    const up = (e: KeyboardEvent) => {
      if (now.current.mine?.held && endsHold(e)) now.current.end();
    };
    const away = () => {
      if (now.current.mine?.held) now.current.end(); // the release would never arrive
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", away);
    };
  }, [on, scope]);

  // leaving (another note, the dialog closed, the lock's screen) keeps it for this place; coming back shows it
  useEffect(() => () => leave(key, me), [key, me]);
  useEffect(() => {
    const { target, place } = now.current;
    if (!claim(target, me)) return;
    try {
      setAt(place?.());
    } catch {
      setAt(undefined); // the text is not drawn yet: at the top
    }
  }, [key, me, version]);
  // nothing of a locked note is readable while its lock is closed; it is there again after
  const shut = !!target.locked && !!lock && !(lock.unlocked && stillCounts(lock));
  const phase = shut ? undefined : mine?.phase;

  // a recording started with the button goes on when you look elsewhere: the tab says so
  const recording = phase?.at === "recording";
  useEffect(() => {
    if (!recording) return;
    document.title = `${DOT}${document.title}`;
    return () => {
      document.title = document.title.replace(DOT, "");
    };
  }, [recording]);

  const busy = !!phase;
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!busy) return;
    // while words wait and you work elsewhere, Escape is not taken from there
    return onEscape((target) => {
      if ((phase?.at === "proposal" || phase?.at === "failed") && !panelRef.current?.contains(target as Node)) return false;
      if (now.current.mine) drop(now.current.mine);
      return true;
    });
  }, [busy, phase?.at]);

  const discard = () => mine && drop(mine);
  const accept = (text: string) => {
    const words = text.trim();
    if (!words) return discard();
    if (insert(words)) discard();
    else toast.error("It could not be put there; the words are still here");
  };

  const button = on ? (
    <button
      type="button"
      className={`btn ghost icon sm speak-mic${phase?.at === "recording" ? " on" : ""}`}
      aria-label={phase?.at === "recording" ? "Stop recording" : "Speak instead of typing"}
      title={`Speak instead of typing (or hold ${HOLD_KEYS})`}
      onMouseDown={(e) => e.preventDefault()} // the cursor stays where the words will go
      onClick={() => (phase?.at === "recording" ? end() : begin(false))}
    >
      {phase?.at === "recording" ? <Square /> : <Mic />}
    </button>
  ) : null;

  const panel = phase && mine ? (
    <div ref={panelRef} className="speak-panel" role="group" aria-label="Speaking" style={at}>
      {phase.at === "proposal" ? (
        <>
          <textarea
            className="speak-words"
            spellCheck={false} // what was heard is not sent anywhere to be checked
            aria-label="What was heard: correct it, then Enter"
            autoFocus={!mine.back} // come back to: what you type next is for the text
            rows={Math.min(6, Math.max(2, Math.ceil(phase.text.length / 48)))}
            value={phase.text}
            onChange={(e) => change(mine, e.target.value)}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              accept(phase.text);
            }}
          />
          <div className="speak-row">
            <span className="faint">{mine.back ? "You said this before you left. Click where it should go, then Insert." : "Heard on this computer. Nothing is in yet."}</span>
            <button type="button" className="btn sm ghost" onClick={discard}>
              Discard
            </button>
            <button type="button" className="btn sm primary" onClick={() => accept(phase.text)}>
              Insert
            </button>
          </div>
        </>
      ) : phase.at === "failed" ? (
        <div className="speak-row" role="alert">
          <span>That was not turned into text: {phase.why} The recording is kept until this page is closed.</span>
          <button type="button" className="btn sm ghost" onClick={discard}>
            Discard
          </button>
          <button type="button" className="btn sm primary" onClick={() => void again(mine)}>
            Try again
          </button>
        </div>
      ) : (
        <div className="speak-row" role="status">
          {phase.at === "recording" ? <i className="speak-dot" aria-hidden /> : <Loader2 className="spin" aria-hidden />}
          <span>
            {phase.at === "recording" ? (
              <>
                Recording <span aria-hidden>{`${Math.floor(phase.seconds / 60)}:${String(phase.seconds % 60).padStart(2, "0")} of ${MAX_SECONDS / 60}:00`}</span>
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
            <button type="button" className="btn sm primary" onClick={end}>
              Done
            </button>
          )}
        </div>
      )}
    </div>
  ) : null;

  return { button, panel, busy };
}
