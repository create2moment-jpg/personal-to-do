/** Marking up a picture of the board. The new one takes its place, one step to undo. */
import { useSyncExternalStore } from "react";
import { api } from "../../lib/api";
import type { LoadedBoard } from "../board/types";
import { MarkupDialog } from "./MarkupDialog";

type For = { board: string; item: string; name: string } | null;
let open: For = null;
const listeners = new Set<() => void>();
export function markUp(what: For): void {
  open = what;
  listeners.forEach((f) => f());
}
const subscribe = (f: () => void) => (listeners.add(f), () => void listeners.delete(f));

export function BoardMarkup({ board }: { board: LoadedBoard }) {
  const what = useSyncExternalStore(subscribe, () => open);
  if (!what || what.board !== board.boardId) return null;
  return (
    <MarkupDialog
      key={what.item + what.name}
      onClose={() => markUp(null)}
      target={{
        where: "boards",
        name: what.name,
        owner: what.board,
        save: async (picture, size) => {
          const { name } = await api.boardImage(what.board, picture);
          if (!board.itemsRef.current.some((i) => i.id === what.item)) throw new Error("The picture is no longer on the board.");
          // as large on the board as before, per pixel
          board.update(new Set([what.item]), (i) => ({ text: name, w: Math.max(16, Math.round((i.w * size.w) / size.was.w)), h: Math.max(16, Math.round((i.h * size.h) / size.was.h)) }));
        },
      }}
    />
  );
}
