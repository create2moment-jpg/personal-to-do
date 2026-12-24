import { keyHint } from "../../lib/keymap";
import { EyeOff, Maximize2, Presentation, Search, X } from "lucide-react";
import { useState } from "react";
import { endShare, setBlurCards, SHARE, useBlurCards } from "../../lib/shareView";
import { cx } from "../../lib/util";
import { DrawButton } from "../board/draw/DrawPanel";
import { SlidesButton } from "../board/slides/SlidesPanel";
import type { LoadedBoard } from "../board/types";
import { ConfirmDialog } from "../ConfirmDialog";
import "../../styles/board-bar.css";
import "../../styles/share.css";

export const fullScreen = () => void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen?.())?.catch(() => undefined);

/** Close the window; a tab that became the view asks once before the whole app shows again. */
export function LeaveShare() {
  const [asking, setAsking] = useState(false);
  const close = () => {
    if (SHARE?.back) return setAsking(true);
    window.close();
    setTimeout(() => setAsking(true), 300); // still here: the browser only closes windows that the app opened
  };
  return (
    <>
      <button type="button" className="btn sm ghost share-leave" onClick={close}>
        <X /> <span className="lbl">{SHARE?.back ? "End share view" : "Close"}</span>
      </button>
      <ConfirmDialog open={asking} title="End the share view?" confirmLabel="End share view" onClose={() => setAsking(false)} onConfirm={endShare}>
        The whole app shows again in this window. Stop sharing it first if others can still see it.
      </ConfirmDialog>
    </>
  );
}

/** The bar of the share view, in place of the board's own: nothing that leads away from this board. */
export function ShareBar({ board }: { board: LoadedBoard }) {
  const { meta, saveState, finder, setFinder, startPresent } = board;
  const blur = useBlurCards();
  return (
    <div className="board-top share-top">
      <span className="board-title">{meta.title}</span>
      <span className={cx("board-save", saveState)} role="status" aria-live="polite">
        {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes…" : "Not saved"}
      </span>
      <div className="board-actions">
        <button className="btn icon sm ghost" aria-label="Find" aria-pressed={finder !== null} title={`Find on this board${keyHint("board.find")}`} onClick={() => setFinder((f) => (f === null ? "" : null))}>
          <Search />
        </button>
        <span className="bar-split">
          <button className="btn sm ghost" aria-label="Present" title="Present: each frame becomes a slide" onClick={startPresent}>
            <Presentation /> <span className="lbl">Present</span>
          </button>
          <SlidesButton board={board} />
        </span>
        <DrawButton board={board} />
        <button className="btn icon sm ghost" aria-label="Blur cards" aria-pressed={blur} title="Hide the words of task and note cards in this view" onClick={() => setBlurCards(!blur)}>
          <EyeOff />
        </button>
        <button className="btn icon sm ghost" aria-label="Full screen" title="Full screen — F" onClick={fullScreen}>
          <Maximize2 />
        </button>
        <LeaveShare />
      </div>
    </div>
  );
}
