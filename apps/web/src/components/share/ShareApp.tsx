import { useEffect, useMemo } from "react";
import { api } from "../../lib/api";
import { randomId } from "../../lib/noteSaver";
import { sayElsewhere } from "../../lib/shareView";
import { UiContext, type UiActions } from "../../lib/ui-store";
import { isTypingTarget } from "../../lib/util";
import { BoardCanvas } from "../board/BoardCanvas";
import { fullScreen } from "./ShareBar";
import "../../styles/board-layout.css";
import "../../styles/share.css";

/**
 * All of the app that a share view has: one board. This is a list of what is let in, not of what is kept out: no sidebar, no
 * command menu, no capture, no reminders, no panels of the rest of the app are mounted here at all.
 */
export function ShareApp({ board }: { board: string }) {
  const ui = useMemo<UiActions>(
    () => ({
      navigate: (view) => view !== "boards" && sayElsewhere("This opens"),
      openTask: () => sayElsewhere("Cards open"),
      openCapture: () => undefined,
      openPalette: () => undefined,
      openShortcuts: () => undefined,
      openLogCall: () => undefined,
      openScheduleMeeting: () => undefined,
      openChecklists: () => undefined,
    }),
    [],
  );
  useEffect(() => {
    document.title = "Share view";
    const onKey = (e: KeyboardEvent) => {
      const k = e.key.toLowerCase();
      // the browser's own search, history and bookmark boxes would show what this person has looked at
      if ((e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && ["k", "e", "h", "j", "l", "o", "d", "p"].includes(k)) e.preventDefault();
      // F: full screen (the frame tool stays in the tool bar). While presenting, the show handles F itself.
      if (k === "f" && !e.ctrlKey && !e.metaKey && !e.altKey && !e.shiftKey && !e.repeat && !isTypingTarget(e.target) && !document.querySelector(".board-shell.presenting, [role='dialog']")) {
        e.preventDefault();
        e.stopPropagation();
        fullScreen();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
  useEffect(() => {
    // no reminders here, and none of the app on the desktop either while this is shown to others
    const page = randomId();
    const say = (left = false) => void api.remindersQuiet(page, left).catch(() => undefined);
    const gone = () => say(true);
    say();
    const t = setInterval(() => say(), 30_000);
    window.addEventListener("pagehide", gone);
    return () => {
      clearInterval(t);
      window.removeEventListener("pagehide", gone);
      gone();
    };
  }, []);
  return (
    <UiContext.Provider value={ui}>
      <main className="share-shell" id="main" tabIndex={-1}>
        <BoardCanvas key={board} boardId={board} />
      </main>
    </UiContext.Provider>
  );
}
