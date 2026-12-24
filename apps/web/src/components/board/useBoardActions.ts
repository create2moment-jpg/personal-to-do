import { keyHint } from "../../lib/keymap";
import { useState } from "react";
import { toast } from "sonner";
import { withGroups } from "../../lib/boardGroups";
import { pictureOf } from "../../lib/boardPicture";
import { type Look, lookOf, withLook } from "../../lib/boardLook";
import { canChangeType, changeType, type ItemType } from "../../lib/boardType";
import { copyPicture } from "../boardExtras";
import type { WithGestures } from "./useBoardGestures";

/** The look that was copied: kept across boards, and holds no words. */
export let copiedLook: Look | null = null;

/** Daily helps: the right-click menu and what it does. */
export function useBoardActions(board: WithGestures) {
  const { itemsRef, selRef, setSel, refs, meta, editing, votingRef, presentingRef, update } = board;
  /** Where the right-click menu is open (screen pixels); null: closed. */
  const [menu, setMenu] = useState<{ x: number; y: number } | null>(null);
  /** A locked board asks before readable content leaves it; this is what runs on yes. */
  const [leaving, setLeaving] = useState<(() => void) | null>(null);

  /** Anything that takes a board's text out of it (a picture, a file) goes through here: a locked board asks first. */
  const askLeaving = (run: () => void) => {
    if (meta?.locked) setLeaving(() => run);
    else run();
  };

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
    askLeaving(run);
  };

  const copyLook = () => {
    const chosen = itemsRef.current.filter((i) => selRef.current.has(i.id));
    const look = chosen.length === 1 ? lookOf(chosen[0]!) : null;
    if (!look) return void toast.warning(chosen.length === 1 ? "This item has no look to copy" : "Select one item to copy its look");
    copiedLook = look;
    toast.success("Look copied");
  };
  /** One step to undo; what has nothing in common with the copied look is left as it is. */
  const pasteLook = () => {
    const look = copiedLook;
    if (!look) return void toast.warning("Copy a look first", { description: `“Copy look” on one item${keyHint("board.copy-look")}.` });
    if (selRef.current.size) update(selRef.current, (i) => withLook(i, look));
  };
  const changeTypeOfSelected = (to: ItemType) => {
    const some = itemsRef.current.some((i) => selRef.current.has(i.id) && canChangeType(i));
    if (some) update(selRef.current, (i) => changeType(i, to));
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

  return { onContextMenu, menu, setMenu, leaving, setLeaving, askLeaving, copyAsPicture, copyLook, pasteLook, changeTypeOfSelected };
}
export type WithActions = WithGestures & ReturnType<typeof useBoardActions>;
