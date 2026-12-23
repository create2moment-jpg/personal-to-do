import { useQuery } from "@tanstack/react-query";
import { Loader2, Mic, Square } from "lucide-react";
import { type CSSProperties, type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { useLockStatus } from "../lib/lock";
import { endsHold, HOLD_KEYS, isHoldKey, MAX_SECONDS, MIN_SECONDS, onEscape, toWav } from "../lib/speaking";
import "../styles/speak.css";

type Phase = { at: "idle" } | { at: "starting" } | { at: "recording"; seconds: number } | { at: "working" } | { at: "proposal"; text: string };

interface Session {
  stream?: MediaStream;
  recorder?: MediaRecorder;
  abort: AbortController;
  held: boolean;
  releasedEarly?: boolean;
  from: number;
  timer?: ReturnType<typeof setInterval>;
}

export interface SpeakAsk {
  /** The hold keys work while the focus is inside this. */
  scope: RefObject<HTMLElement>;
  /** Put the accepted words where the cursor is, as typing would. False: it could not, keep them. */
  insert: (text: string) => boolean;
  /** Another pad or note: what was not accepted is dropped. */
  of?: string;
  /** The note or board the words are for: the server refuses them when its lock is closed. */
  noteId?: string;
  boardId?: string;
  locked?: boolean;
  /** Where to show the panel, for a place that has a cursor. */
  place?: () => CSSProperties | undefined;
}

export const useSpeechStatus = () => useQuery({ queryKey: ["speech"], queryFn: api.speechStatus, staleTime: 30_000 });

const DOT = "\u{1F534} ";

let taken = false; // one recording at a time, wherever it was asked for

/** A microphone button and what goes with it: recording, waiting, and the words to accept. */
export function useSpeak({ scope, insert, of, noteId, boardId, locked, place }: SpeakAsk): { button: ReactNode; panel: ReactNode; busy: boolean } {
  const { data: status } = useSpeechStatus();
  const lock = useLockStatus().data;
  const on = !!status?.enabled && !!status.available;
  const [phase, setPhase] = useState<Phase>({ at: "idle" });
  const session = useRef<Session | null>(null);
  const [at, setAt] = useState<CSSProperties>();

  const quiet = (s: Session) => {
    clearInterval(s.timer);
    s.stream?.getTracks().forEach((t) => t.stop()); // the browser's recording light goes out
  };
  const drop = () => {
    const s = session.current;
    session.current = null;
    if (s) {
      s.abort.abort();
      if (s.recorder?.state === "recording") s.recorder.stop();
      quiet(s);
      taken = false;
    }
    setPhase({ at: "idle" });
  };

  const finish = async (s: Session, chunks: Blob[]) => {
    quiet(s);
    if (session.current !== s) return; // dropped
    const seconds = (performance.now() - s.from) / 1000;
    if (seconds < MIN_SECONDS) {
      drop();
      toast(`Hold ${HOLD_KEYS} while you speak`);
      return;
    }
    setPhase({ at: "working" });
    try {
      const wav = await toWav(new Blob(chunks, { type: s.recorder!.mimeType }));
      const { text } = await api.speechText(wav, { noteId, boardId }, s.abort.signal);
      if (session.current !== s) return;
      if (!text) {
        drop();
        toast("No words were heard");
        return;
      }
      setPhase({ at: "proposal", text });
    } catch (e) {
      if (session.current !== s) return;
      drop();
      toast.error("That was not turned into text", { description: errorText(e) });
    }
  };

  const stop = () => {
    const s = session.current;
    if (!s) return;
    if (!s.recorder) s.releasedEarly = true;
    else if (s.recorder.state === "recording") s.recorder.stop();
  };

  const start = async (held: boolean) => {
    if (taken || !on) return;
    if (!navigator.mediaDevices?.getUserMedia) {
      toast.error("The browser gives no microphone here", { description: "It does on this computer's own address (127.0.0.1) and over https." });
      return;
    }
    taken = true;
    const s: Session = { abort: new AbortController(), held, from: 0 };
    session.current = s;
    setAt(place?.());
    setPhase({ at: "starting" });
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (session.current !== s) return stream.getTracks().forEach((t) => t.stop());
      s.stream = stream;
      if (s.releasedEarly) {
        drop();
        toast(`Hold ${HOLD_KEYS} while you speak`);
        return;
      }
      const chunks: Blob[] = [];
      s.recorder = new MediaRecorder(stream);
      s.recorder.ondataavailable = (e) => void chunks.push(e.data);
      s.recorder.onstop = () => void finish(s, chunks);
      s.recorder.start();
      s.from = performance.now();
      setPhase({ at: "recording", seconds: 0 });
      s.timer = setInterval(() => {
        const seconds = Math.floor((performance.now() - s.from) / 1000);
        if (seconds >= MAX_SECONDS) stop();
        else setPhase({ at: "recording", seconds });
      }, 250);
    } catch (e) {
      if (session.current !== s) return;
      drop();
      toast.error("The microphone could not be used", { description: errorText(e) });
    }
  };

  // the newest of these, for listeners that are set up once
  const now = useRef({ start, stop, drop });
  now.current = { start, stop, drop };

  useEffect(() => {
    if (!on) return;
    const down = (e: KeyboardEvent) => {
      if (!isHoldKey(e) || !scope.current?.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      if (!e.repeat) void now.current.start(true);
    };
    const up = (e: KeyboardEvent) => {
      if (session.current?.held && endsHold(e)) now.current.stop();
    };
    const away = () => {
      if (session.current?.held) now.current.stop(); // the release would never arrive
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

  // leaving (another note, the dialog closed, the lock's screen) drops it
  useEffect(() => () => now.current.drop(), [of]);
  const shut = !!locked && lock?.unlocked === false;
  useEffect(() => {
    if (shut) now.current.drop();
  }, [shut]);

  // a recording started with the button goes on when you look elsewhere: the tab says so
  const recording = phase.at === "recording";
  useEffect(() => {
    if (!recording) return;
    document.title = `${DOT}${document.title}`;
    return () => {
      document.title = document.title.replace(DOT, "");
    };
  }, [recording]);

  const busy = phase.at !== "idle";
  const panelRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!busy) return;
    // while a proposal waits and you work elsewhere, Escape is not taken from there
    return onEscape((target) => {
      if (phase.at === "proposal" && !panelRef.current?.contains(target as Node)) return false;
      now.current.drop();
      return true;
    });
  }, [busy, phase.at]);

  const accept = (text: string) => {
    const words = text.trim();
    if (!words) return drop();
    if (insert(words)) drop();
    else toast.error("It could not be put there; the words are still here");
  };

  const button = on ? (
    <button
      type="button"
      className={`btn ghost icon sm speak-mic${phase.at === "recording" ? " on" : ""}`}
      aria-label={phase.at === "recording" ? "Stop recording" : "Speak instead of typing"}
      title={`Speak instead of typing (or hold ${HOLD_KEYS})`}
      onMouseDown={(e) => e.preventDefault()} // the cursor stays where the words will go
      onClick={() => (phase.at === "recording" ? stop() : void start(false))}
    >
      {phase.at === "recording" ? <Square /> : <Mic />}
    </button>
  ) : null;

  const panel = busy ? (
    <div ref={panelRef} className="speak-panel" role="group" aria-label="Speaking" style={at}>
      {phase.at === "proposal" ? (
        <>
          <textarea
            className="speak-words"
            spellCheck={false} // what was heard is not sent anywhere to be checked
            aria-label="What was heard: correct it, then Enter"
            autoFocus
            rows={Math.min(6, Math.max(2, Math.ceil(phase.text.length / 48)))}
            value={phase.text}
            onChange={(e) => setPhase({ at: "proposal", text: e.target.value })}
            onKeyDown={(e) => {
              if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
              e.preventDefault();
              e.stopPropagation();
              accept(phase.text);
            }}
          />
          <div className="speak-row">
            <span className="faint">Heard on this computer. Nothing is in yet.</span>
            <button type="button" className="btn sm ghost" onClick={drop}>
              Discard
            </button>
            <button type="button" className="btn sm primary" onClick={() => accept(phase.text)}>
              Insert
            </button>
          </div>
        </>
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
          <button type="button" className="btn sm ghost" onClick={drop}>
            Cancel
          </button>
          {phase.at === "recording" && (
            <button type="button" className="btn sm primary" onClick={stop}>
              Done
            </button>
          )}
        </div>
      )}
    </div>
  ) : null;

  return { button, panel, busy };
}
