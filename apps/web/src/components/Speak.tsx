/**
 * The place side of speaking (B-141, B-178): a place says how it takes words and gets the small microphone beside it.
 * Recording, the sign and the words to check are one for the whole app (components/voice/VoiceHost.tsx).
 */
import { useQuery } from "@tanstack/react-query";
import { Mic, Square } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "../lib/api";
import { keyHint } from "../lib/keymap";
import { claim, leave, onSpoken, register, spokenChanges, spokenFor, start, stop, type VoiceTarget } from "../lib/voice/controller";

export const useSpeechStatus = () => useQuery({ queryKey: ["speech"], queryFn: api.speechStatus, staleTime: 30_000 });
/** Switched on and able to: undefined while that is not known. */
export const useSpeechOn = () => {
  const { data } = useSpeechStatus();
  return data && !!data.enabled && !!data.available;
};

export function useVoiceTarget(target: VoiceTarget): { button: ReactNode; busy: boolean } {
  const on = useSpeechOn();
  const [me] = useState(() => Symbol("speak"));
  const version = useSyncExternalStore(onSpoken, spokenChanges);
  const { key } = target.place;
  const found = spokenFor(key);
  const mine = found?.owner === me ? found : undefined;
  // the newest of these, for the controller, which is given the place once
  const now = useRef(target);
  now.current = target;

  useEffect(
    () =>
      register(me, {
        get place() {
          return now.current.place;
        },
        insert: (words) => now.current.insert(words),
        caret: () => now.current.caret?.() ?? null,
        owns: (el) => !!now.current.owns?.(el),
        scope: () => now.current.scope?.() ?? null,
      }),
    [me],
  );
  // leaving (another note, the dialog closed, the lock's screen) keeps it for this place; coming back shows it
  useEffect(() => () => leave(key, me), [key, me]);
  useEffect(() => {
    // a moment later: React's double run of effects in development must not count as leaving a recording
    const t = setTimeout(() => claim(now.current.place, me));
    return () => clearTimeout(t);
  }, [key, me, version]);

  const recording = mine?.phase.at === "recording";
  const button = on ? (
    <button
      type="button"
      data-voice-control=""
      className={`btn ghost icon sm speak-mic${recording ? " on" : ""}`}
      aria-label={recording ? "Stop recording" : "Speak instead of typing"}
      title={`Speak instead of typing${keyHint("app.speak")}`}
      onMouseDown={(e) => e.preventDefault()} // the cursor stays where the words will go
      onClick={() => (mine && recording ? stop(mine) : void start(now.current.place, me, false))}
    >
      {recording ? <Square /> : <Mic />}
    </button>
  ) : null;

  return { button, busy: !!mine };
}
