import { useState } from "react";
import { toast } from "sonner";
import { withGroups } from "../../lib/boardGroups";
import { pictureOf } from "../../lib/boardPicture";
import { copyPicture } from "../boardExtras";
import type { WithGestures } from "./useBoardGestures";

/** Daily helps: the right-click menu and what it does. */
export function useBoardActions(board: WithGestures) {
  const { itemsRef, selRef, setSel, refs, meta, editing, votingRef, presentingRef } = board;
  /** Where the right-click menu is open (screen pixels); null: closed. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** A locked board asks before readable content leaves it; this is what runs on yes. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);

  const copyAsPicture = (background?: string) => {
    const what = pictureOf(itemsRef.current, selRef.current);
    if (!what) return;
    const run = () =>
      void copyPicture(what.items, refs, meta?.title ?? "board", what.box, background)
        .then((r) => {
          if (r.copied) toast.success("Picture copied");
          else toast.warning("The browser did not allow the clipboard", { description: "Save the picture as a file instead.", action: { label: "Download", onClick: r.file }, duration: 20_000 });
        })
        .catch((e: Error) => toast.error(`Could not make the picture: ${e.message}`));
    if (meta?.locked) setLeaving(() => run);
    else run();
  };

  /** Right-click (or the menu key): what was clicked is selected and the menu opens. On text boxes the browser's own stays. */
  const onContextMenu = (e: React.MouseEvent) => {
    const target = e.target as HTMLElement;
    if (editing || votingRef.current || presentingRef.current !== null || target.closest("input, textarea, [contenteditable=true], a, .b-toolbar, .b-comments-panel, .b-comment-pop")) return;
    const id = target.closest<HTMLElement>("[data-item]")?.dataset.item;
    if (id && !selRef.current.has(id)) setSel(withGroups([id], itemsRef.current));
    else if (!id && !selRef.current.size) return;
    e.preventDefault();
    const r = target.getBoundingClientRect();
    const byKey = !e.clientX && !e.clientY;
    setMenu(byKey ? { x: r.left + 8, y: r.top + 8 } : { x: e.clientX, y: e.clientY });
  };

  return { onContextMenu, menu, setMenu, leaving, setLeaving, copyAsPicture };
}
export type WithActions = WithGestures & ReturnType<typeof useBoardActions>;
