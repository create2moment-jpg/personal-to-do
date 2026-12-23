import { CirclePlus, Columns3, GitFork, ImagePlus, Link2 } from "lucide-react";
import { useState } from "react";
import { inShareView } from "../../lib/shareView";
import { type BarItem, BarMenu } from "./BarMenu";
import { setOutcome } from "./outcome/store";
import type { LoadedBoard } from "./types";

/** What puts things on the board that is not a drawing tool. */
export const insertItems = (board: LoadedBoard): BarItem[] => (inShareView ? allItems(board).filter((i) => i.label === "Insert kanban") : allItems(board));
// (in a share view: no file chooser with its recent files, no list of tasks or notes; pictures can be pasted or dropped)
const allItems = (board: LoadedBoard): BarItem[] => [
  { label: "Image", run: () => board.imageInput.current?.click(), icon: <ImagePlus /> },
  { label: "Card", run: () => board.setCardPicker(true), icon: <Link2 /> },
  { label: "Insert kanban", run: board.insertKanban, icon: <Columns3 /> },
  { label: "Mind map of a note", run: () => setOutcome(board.boardId, { mindmap: true }), icon: <GitFork /> },
];

/** In the tool bar, with the other things that add to the board. */
export function InsertMenu({ board }: { board: LoadedBoard }) {
  const [open, setOpen] = useState(false);
  return (
    <BarMenu menu="Insert" side className="btn icon ghost" aria-label="Insert" title={inShareView ? "Insert: kanban (paste or drop a picture to add it)" : "Insert: image (or paste / drop one), card of a task or note, kanban, mind map of a note"} open={open} setOpen={setOpen} items={insertItems(board)}>
      <CirclePlus />
    </BarMenu>
  );
}
