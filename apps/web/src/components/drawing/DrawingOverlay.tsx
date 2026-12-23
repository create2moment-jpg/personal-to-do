/** A board opened where it was drawn: over the page, which stays as it is behind it. */
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import { api } from "../../lib/api";
import { settleOpenBoard } from "../../lib/shareView";
import { UiContext, useUi } from "../../lib/ui-store";
import { BoardCanvas } from "../board/BoardCanvas";
import { InPlace } from "./inPlace";
import { drawing, openDrawing, subscribeDrawing, type Drawing } from "./store";
import "../../styles/drawing.css";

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
    await settleOpenBoard()?.catch(() => undefined);
    openDrawing(null);
    void qc.invalidateQueries({ queryKey: ["boards"] });
    void qc.invalidateQueries({ queryKey: ["board", shown.board] });
    // a board deleted or locked away meanwhile has no name to follow
    const now = await api.board(shown.board).catch(() => null);
    if (now) shown.onClose?.(now.board.title);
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
      // the board hears Escape once something on it has the keys; until then it is heard here
      onKeyDown={(e) => e.key === "Escape" && e.target === box.current && void close.current()}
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
