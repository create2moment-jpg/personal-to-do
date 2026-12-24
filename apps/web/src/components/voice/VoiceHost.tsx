/**
 * Speaking, once for the whole app (B-178): the held key, the sign, Escape, the tab's title and what a screen reader
 * hears. docs/specs/voice-everywhere.md.
 */
import { useEffect, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { pressed, useKeymap } from "../../lib/keymap";
import { useLockStatus } from "../../lib/lock";
import { stillCounts } from "../../lib/lockOrder";
import { endsHold, onEscape } from "../../lib/speaking";
import { announcement, drop, leave, onSpoken, PENDING, sessions, type Spoken, spokenChanges, stop, targetOf } from "../../lib/voice/controller";
import { noteChanges, onNote, voiceNote } from "../../lib/voice/note";
import { fields, useBegin } from "./begin";
import { VoiceNoteSign } from "./VoiceNoteSign";
import { VoiceSign } from "./VoiceSign";
import "../../styles/speak.css";

const DOT = "\u{1F534} ";
const SAID: Record<Spoken["phase"]["at"], string> = {
  starting: "Waiting for the microphone.",
  recording: "Recording.",
  working: "Turning it into words.",
  proposal: "The words are ready to be checked, then Insert.",
  failed: "That was not turned into text.",
};

const NOTE_SAID = {
  starting: "Waiting for the microphone.",
  recording: "Recording a voice note.",
  paused: "The voice note is paused.",
  working: "Turning the voice note into words.",
  saving: "Saving the voice note.",
  waiting: "A voice note is waiting for the lock to be opened.",
};

export function VoiceHost() {
  useSyncExternalStore(onSpoken, spokenChanges);
  useKeymap();
  useSyncExternalStore(onNote, noteChanges);
  const note = voiceNote();
  const lock = useLockStatus().data;
  const begin = useBegin();
  const layer = useRef<HTMLDivElement>(null);
  const held = useRef(""); // the key that is held

  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (!pressed(e, "app.speak")) return;
      e.preventDefault();
      e.stopPropagation();
      if (e.repeat) return;
      held.current = e.code;
      begin(true, () => held.current !== "");
    };
    const holding = () => sessions().find((s) => s.held && (s.phase.at === "starting" || s.phase.at === "recording"));
    const up = (e: KeyboardEvent) => {
      if (!held.current || !endsHold(e, held.current)) return;
      held.current = "";
      const s = holding();
      if (s) stop(s);
    };
    const away = () => {
      const s = holding();
      if (s) stop(s); // the release would never arrive
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up, true);
    window.addEventListener("blur", away);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", away);
    };
  }, [begin]);

  // nothing of a locked note is readable while its lock is closed; it is there again after
  const shut = (s: Spoken) => !!s.place.locked && !!lock && !(lock.unlocked && stillCounts(lock));
  const shown = sessions().filter((s) => (s.owner === PENDING || targetOf(s.owner)) && !shut(s));
  const active = shown.find((s) => s.phase.at !== "proposal" && s.phase.at !== "failed") ?? shown[shown.length - 1];

  // a field that is no longer on the page: its words wait, and a message says so
  const any = sessions().length > 0;
  useEffect(() => {
    if (!any) return;
    const look = () => {
      for (const [el, f] of fields)
        if (!el.isConnected) {
          fields.delete(el);
          leave(f.key, f.owner);
          f.forget();
        }
    };
    const timer = setInterval(look, 250);
    return () => clearInterval(timer);
  }, [any]);

  // a recording started with the button goes on when you look elsewhere: the tab says so
  const recording = sessions().some((s) => s.phase.at === "recording") || note?.at === "recording";
  useEffect(() => {
    if (!recording) return;
    document.title = `${DOT}${document.title}`;
    return () => {
      document.title = document.title.replace(DOT, "");
    };
  }, [recording]);

  const busy = shown.length > 0;
  const now = useRef(shown);
  now.current = shown;
  useEffect(() => {
    if (!busy) return;
    // while words wait and you work elsewhere, Escape is not taken from there
    return onEscape((target) => {
      const running = now.current.find((s) => s.phase.at !== "proposal" && s.phase.at !== "failed");
      const inside = target instanceof Element && !!target.closest(".voice-sign");
      const s = running ?? (inside ? now.current[now.current.length - 1] : undefined);
      if (!s) return false;
      drop(s);
      return true;
    });
  }, [busy]);

  // inside an open dialog the sign belongs to the dialog, or the keyboard could not reach it
  const floating: Spoken[] = [];
  const inDialog = new Map<Element, Spoken[]>();
  for (const s of shown) {
    const dialog = targetOf(s.owner)?.scope?.()?.closest('[role="dialog"]');
    if (dialog) inDialog.set(dialog, [...(inDialog.get(dialog) ?? []), s]);
    else floating.push(s);
  }

  return (
    <>
      <div className="sr-only" role="status" data-voice-said="">
        {active ? SAID[active.phase.at] : note && note.at !== "failed" ? NOTE_SAID[note.at] : announcement()}
      </div>
      {createPortal(
        <div ref={layer} className="voice-float">
          {note && <VoiceNoteSign n={note} />}
          {floating.map((s) => (
            <VoiceSign key={s.place.key} s={s} inDialog={false} />
          ))}
        </div>,
        document.body,
      )}
      {[...inDialog].map(([dialog, list]) =>
        createPortal(
          list.map((s) => <VoiceSign key={s.place.key} s={s} inDialog />),
          dialog,
        ),
      )}
    </>
  );
}
