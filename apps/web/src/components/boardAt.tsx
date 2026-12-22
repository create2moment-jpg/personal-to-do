import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { parseBoardArg, viewAt } from "../lib/boardAt";
import { BoardsView } from "../views/BoardsView";

/** The Boards screen, or one board opened at an item (`<board>~<item>`, the link of an Assistant source). The board's saved
 *  view is moved to the item first, then the board opens there and the item gets the focus (which selects it). */
export function BoardAt({ arg }: { arg?: string }) {
  const { boardId, itemId } = parseBoardArg(arg);
  return itemId && boardId ? <AtItem key={arg} boardId={boardId} itemId={itemId} /> : <BoardsView boardId={boardId} />;
}

function AtItem({ boardId, itemId }: { boardId: string; itemId: string }) {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    let left = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const focus = (tries: number) => {
      if (left) return;
      const el = document.querySelector<HTMLElement>(`.board-stage [data-item="${CSS.escape(itemId)}"], .board-stage [data-pin="${CSS.escape(itemId)}"]`);
      if (el) el.focus({ preventScroll: true });
      else if (tries > 0) timer = setTimeout(() => focus(tries - 1), 100);
    };
    const open = async () => {
      try {
        const r = await api.board(boardId);
        const main = document.getElementById("main");
        const view = viewAt(r.items, itemId, { w: main?.clientWidth || window.innerWidth, h: (main?.clientHeight || window.innerHeight) - 60 }, r.board.viewport.zoom);
        if (left) return;
        if (view) await api.updateBoard(boardId, { viewport: view });
        else toast("That item is no longer on the board");
      } catch {
        /* locked, deleted or offline: the board screen says so itself */
      }
      if (left) return;
      setReady(true);
      focus(50);
    };
    void open();
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [boardId, itemId]);
  return ready ? <BoardsView boardId={boardId} /> : null;
}
