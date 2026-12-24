/** The microphone of the whole app: in the gadget dock, on phones in the bar, floating where the dock is hidden. */
import { Mic, Square } from "lucide-react";
import { useSyncExternalStore } from "react";
import { keyHint, useKeymap } from "../../lib/keymap";
import { useMiscPrefs } from "../../lib/miscPrefs";
import { onSpoken, sessions, spokenChanges, stop } from "../../lib/voice/controller";
import { useBegin } from "./begin";

export function VoiceButton({ className }: { className: string }) {
  useSyncExternalStore(onSpoken, spokenChanges);
  useKeymap();
  const begin = useBegin();
  const { voiceButton } = useMiscPrefs();
  const running = sessions().find((s) => s.phase.at === "recording");
  // no microphone on the Vault page
  if ((!voiceButton || window.location.hash.startsWith("#/vault")) && !running) return null;
  return (
    <button
      type="button"
      data-voice-control=""
      className={`${className} voice-mic${running ? " on" : ""}`}
      aria-label={running ? "Stop the recording" : "Microphone: speak anywhere"}
      title={running ? "Stop the recording" : `Speak anywhere${keyHint("app.speak")}`}
      onMouseDown={(e) => e.preventDefault()} // the cursor stays where the words will go
      onClick={() => (running ? stop(running) : begin(false))}
    >
      {running ? <Square /> : <Mic />}
    </button>
  );
}
