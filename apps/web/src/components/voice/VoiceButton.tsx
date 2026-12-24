/** The microphone of the whole app: in the gadget dock, on phones in the bar, floating where the dock is hidden. */
import { Mic, Square } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useSyncExternalStore } from "react";
import { keyHint, useKeymap } from "../../lib/keymap";
import { useMiscPrefs } from "../../lib/miscPrefs";
import { onSpoken, sessions, spokenChanges, stop } from "../../lib/voice/controller";
import { noteChanges, noteRecords, onNote, startVoiceNote, stopNote } from "../../lib/voice/note";
import { useBegin } from "./begin";

/** Held this long, the button starts a voice note. */
const LONG_MS = 600;

export function VoiceButton({ className }: { className: string }) {
  useSyncExternalStore(onSpoken, spokenChanges);
  useKeymap();
  const begin = useBegin();
  const { voiceButton } = useMiscPrefs();
  useSyncExternalStore(onNote, noteChanges);
  const qc = useQueryClient();
  const long = useRef<{ timer?: ReturnType<typeof setTimeout>; fired?: boolean }>({});
  const session = sessions().find((s) => s.phase.at === "recording");
  const running = !!session || noteRecords();
  const let_go = () => clearTimeout(long.current.timer);
  // no microphone on the Vault page
  if ((!voiceButton || window.location.hash.startsWith("#/vault")) && !running) return null;
  return (
    <button
      type="button"
      data-voice-control=""
      className={`${className} voice-mic${running ? " on" : ""}`}
      aria-label={running ? "Stop the recording" : "Microphone: speak anywhere"}
      title={running ? "Stop the recording" : `Speak anywhere${keyHint("app.speak")}. Hold the button for a voice note.`}
      onMouseDown={(e) => e.preventDefault()} // the cursor stays where the words will go
      onPointerDown={(e) => {
        long.current.fired = false;
        if (running || e.button !== 0) return;
        long.current.timer = setTimeout(() => {
          long.current.fired = true;
          void startVoiceNote(qc);
        }, LONG_MS);
      }}
      onPointerUp={let_go}
      onPointerLeave={let_go}
      onPointerCancel={let_go}
      onContextMenu={(e) => e.preventDefault()} // a long press on a touch screen
      onClick={() => {
        if (long.current.fired) return void (long.current.fired = false);
        if (session) stop(session);
        else if (running) stopNote();
        else begin(false);
      }}
    >
      {running ? <Square /> : <Mic />}
    </button>
  );
}
