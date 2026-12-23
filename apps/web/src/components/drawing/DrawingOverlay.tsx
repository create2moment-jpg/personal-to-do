/** A board opened where it was drawn: over the page, which stays as it is behind it. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { settleOpenBoard } from "../../lib/shareView";
import { UiContext, useUi } from "../../lib/ui-store";
import { BoardCanvas } from "../board/BoardCanvas";
import { InPlace } from "./inPlace";
import { drawing, openDrawing, subscribeDrawing, type Drawing } from "./store";
import "../../styles/drawing.css";

const SAVE_WAIT_MS = 3000;

export function DrawingOverlay() {
  const shown = useSyncExternalStore(subscribeDrawing, drawing);
  return shown ? <Over key={shown.board} shown={shown} /> : null;
}

function Over({ shown }: { shown: Drawing }) {
  const ui = useUi();
  const qc = useQueryClient();
  const box = useRef<HTMLDivElement>(null);
  const closing = useRef(false);
  const close = useRef(async () => {});
  close.current = async () => {
    if (closing.current) return;
    closing.current = true;
    // a save that never answers must not hold the page: the board keeps what is unsent, as on the Boards screen
    await Promise.race([settleOpenBoard()?.catch(() => undefined), new Promise((done) => setTimeout(done, SAVE_WAIT_MS))]);
    openDrawing(null);
    void qc.invalidateQueries({ queryKey: ["boards"] });
    void qc.invalidateQueries({ queryKey: ["board", shown.board] });
  };
  const inner = useMemo(
    () => ({
      ...ui,
      navigate: (view: Parameters<typeof ui.navigate>[0], arg?: string) => {
        void close.current();
        if (view !== "boards" || arg) ui.navigate(view, arg);
      },
    }),
    [ui],
  );
  useEffect(() => {
    // the page behind takes no clicks and no keys meanwhile
    const behind = [...document.querySelectorAll<HTMLElement>("#main, .sidebar, .rail")];
    const before = document.activeElement as HTMLElement | null;
    behind.forEach((el) => (el.inert = true));
    box.current?.focus();
    const gone = () => void close.current();
    window.addEventListener("hashchange", gone);
    return () => {
      window.removeEventListener("hashchange", gone);
      behind.forEach((el) => (el.inert = false));
      before?.focus?.();
    };
  }, []);
  return createPortal(
    <div
      className="drawing-over"
      ref={box}
      tabIndex={-1}
      role="region"
      aria-label="Drawing"
    >
      <UiContext.Provider value={inner}>
        <InPlace.Provider value={true}>
          <BoardCanvas key={shown.board} boardId={shown.board} />
        </InPlace.Provider>
      </UiContext.Provider>
    </div>,
    document.body,
  );
}
