import type { QueryClient } from "@tanstack/react-query";
import { ArrowLeft, Columns3, Copy, Download, ImagePlus, Link2, Lock, LockOpen, MessageSquare, MoreHorizontal, GitFork, Presentation, Search, Trash2, Vote } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { type BoardMeta, openComments } from "../../lib/board";
import { loadGone } from "../../lib/boardGone";
import { ensureUnlocked, lockedPicturesNote } from "../../lib/lock";
import { cx } from "../../lib/util";
import { useKeptField } from "../../lib/useKeptField";
import { restoreBoard } from "../boardTrash";
import { DrawButton } from "./draw/DrawPanel";
import { IdeasButton } from "./outcome/IdeasPanel";
import { setOutcome } from "./outcome/store";
import { SlidesButton } from "./slides/SlidesPanel";
import { EXPORTS, NOTES_EXPORTS } from "./tools";
import type { LoadedBoard } from "./types";

/** Delete a board now (it waits in "Recently deleted" until you delete it for good); the toast's Undo brings it back. */
async function deleteBoardWithUndo(qc: QueryClient, id: string, title: string): Promise<boolean> {
  try {
    await api.deleteBoard(id);
  } catch (e) {
    toast.error(`Could not delete the board: ${(e as Error).message}`);
    return false;
  }
  qc.setQueryData<BoardMeta[]>(["boards"], (old) => old?.filter((b) => b.id !== id));
  qc.removeQueries({ queryKey: ["board", id] }); // note previews must not keep showing it
  for (const k of ["boards", "board-trash"]) void qc.invalidateQueries({ queryKey: [k] });
  toast(`Deleted “${title}”`, {
    id: `board-delete-${id}`,
    description: "It is in Recently deleted on the Boards screen.",
    duration: 8000,
    action: {
      label: "Undo",
      onClick: () => void restoreBoard(qc, id).catch((e: Error) => toast.error(`Could not restore the board: ${e.message}`)),
    },
  });
  return true;
}

/** The board's name, saved when you leave it. */
function BoardTitle({ boardId, title, onSaved }: { boardId: string; title: string; onSaved: (title: string) => void }) {
  const field = useKeptField("board.title", boardId, title, { required: true, onSaved });
  return (
    <input
      className="board-title"
      aria-label="Board title"
      value={field.value}
      onChange={(e) => field.change(e.target.value)}
      onBlur={() => void field.flush()}
      onKeyDown={(e) => e.key === "Enter" && (e.target as HTMLInputElement).blur()}
    />
  );
}

/** The bar above the canvas: title, save state and the board's actions. */
export function BoardTopBar({ board }: { board: LoadedBoard }) {
  const {
    boardId, ui, qc, meta, setMeta, items, refs, setCardPicker, imageInput, saveState, commentsPanel, setCommentsPanel, voting, finder, setFinder,
    exportOpen, setExportOpen, moreOpen, setMoreOpen, startPresent, lockedRef, load, settle, leaveToBoards, reofferSoon, toggleVoting, insertKanban,
    placeImage, askLeaving,
  } = board;
  const openCount = openComments(items).length;
  const exports = !meta.locked && items.some((i) => i.kind === "frame" && i.style.notes) ? [...EXPORTS, ...NOTES_EXPORTS] : EXPORTS;
  const copyLink = async () => {
    await navigator.clipboard.writeText(`[[board:${meta.title}]]`).catch(() => undefined);
    toast.success("Link copied", { description: `Paste [[board:${meta.title}]] into any note.` });
  };
  const toggleLock = async () => {
    await settle();
    if (!meta.locked && loadGone(boardId).length) {
      // their text is stored readable in this browser: decide about it first, then nothing readable stays behind
      toast.error("Restore or discard the kept text first", { description: "Then lock the board." });
      toast.dismiss(`board-gone-${boardId}`); // it may be up already: offered again, next to the reason
      reofferSoon();
      return;
    }
    if (!(await ensureUnlocked())) return;
    try {
      const b = meta.locked ? await api.removeBoardLock(boardId) : await api.lockBoard(boardId);
      lockedRef.current = !!b.locked;
      setMeta(b);
      void qc.invalidateQueries({ queryKey: ["boards"] });
      if (b.locked) await load({ keepView: true }); // saves onto the board what closed tabs left in this browser, then removes it
      toast.success(b.locked ? "Board locked" : "Lock removed", { description: b.locked ? lockedPicturesNote(b.pictures_open) : undefined });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const runExport = (fn: (typeof exports)[number][1]) => {
    setExportOpen(false);
    askLeaving(() => void fn(items, refs, meta.title).catch((e: Error) => toast.error(`Export failed: ${e.message}`)));
  };
  const removeBoard = async () => {
    await settle(); // nothing typed in the last moments is lost if the delete is undone
    if (await deleteBoardWithUndo(qc, boardId, meta.title)) ui.navigate("boards");
  };
  return (
    <div className="board-top">
      <button className="btn icon sm ghost" aria-label="All boards" onClick={() => leaveToBoards()}>
        <ArrowLeft />
      </button>
      <BoardTitle boardId={boardId} title={meta.title} onSaved={(title) => setMeta({ ...meta, title })} />
      <span className={cx("board-save", saveState)} role="status" aria-live="polite">
        {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes…" : "Not saved"}
      </span>
      <div className="board-actions">
        <button className="btn sm ghost" aria-pressed={finder !== null} title="Find on this board — Ctrl+F" onClick={() => setFinder((f) => (f === null ? "" : null))}>
          <Search /> <span className="lbl">Find</span>
        </button>
        <button className="btn sm ghost" title="Present: each frame becomes a slide (← → to move, G for all slides, Z to zoom, S for the presenter window, P for the pointer, B for a black screen, Esc to stop)" onClick={startPresent}>
          <Presentation /> <span className="lbl">Present</span>
        </button>
        <SlidesButton board={board} />
        <IdeasButton board={board} />
        <DrawButton board={board} />
        <span className="board-wide">
          <button className="btn sm ghost" title="Copy a link to paste into a note — the note then shows this board" onClick={copyLink}>
            <Copy /> Link for a note
          </button>
          <button className="btn sm ghost" title={meta.locked ? "Store this board unencrypted again" : "Encrypt this board's text and pictures with your lock password; it is left out of search"} onClick={() => void toggleLock()}>
            {meta.locked ? <LockOpen /> : <Lock />} {meta.locked ? "Remove lock" : "Lock"}
          </button>
          <button className="btn sm ghost" onClick={() => imageInput.current?.click()} title="Add an image (or paste / drop one on the board)">
            <ImagePlus /> Image
          </button>
          <button className="btn icon sm ghost" aria-label="Insert kanban" title="Insert kanban: three columns (To do, Doing, Done)" onClick={insertKanban}>
            <Columns3 />
          </button>
          <button className="btn sm ghost" onClick={() => setCardPicker(true)} title="Add a live card for a task or note">
            <Link2 /> Card
          </button>
          <button className="btn icon sm ghost" aria-label="Mind map of a note" title="Put a note on this board as a mind map" onClick={() => setOutcome(boardId, { mindmap: true })}>
            <GitFork />
          </button>
          <button className="btn sm ghost" aria-pressed={commentsPanel} title="Your review comments on this board" onClick={() => setCommentsPanel((o) => !o)}>
            <MessageSquare /> Comments {openCount}
          </button>
          <button className="btn sm ghost" aria-pressed={voting} title="Dot-voting for workshops: click items to add dots" onClick={toggleVoting}>
            <Vote /> Vote
          </button>
          <span style={{ position: "relative" }}>
            <button className="btn sm ghost" aria-expanded={exportOpen} onClick={() => setExportOpen((o) => !o)} title="Download the board">
              <Download /> Export
            </button>
            {exportOpen && (
              <div className="menu-pop" role="menu" aria-label="Export" onMouseLeave={() => setExportOpen(false)}>
                {exports.map(([label, fn]) => (
                  <button key={label} role="menuitem" onClick={() => runExport(fn)}>
                    {label}
                  </button>
                ))}
              </div>
            )}
          </span>
          <button className="btn icon sm ghost danger" aria-label="Delete board" onClick={removeBoard}>
            <Trash2 />
          </button>
        </span>
        <span className="board-narrow" style={{ position: "relative" }}>
          <button className="btn sm ghost" aria-label="More board actions" aria-expanded={moreOpen} aria-haspopup="menu" onClick={() => setMoreOpen((o) => !o)}>
            <MoreHorizontal /> <span className="lbl">More</span>
          </button>
          {moreOpen && (
            <div className="menu-pop board-more" role="menu" aria-label="More board actions" onMouseLeave={() => setMoreOpen(false)}>
              {(
                [
                  ["Link for a note", copyLink],
                  [meta.locked ? "Remove lock" : "Lock", () => void toggleLock()],
                  ["Image", () => imageInput.current?.click()],
                  ["Insert kanban", insertKanban],
                  ["Card", () => setCardPicker(true)],
                  ["Mind map of a note", () => setOutcome(boardId, { mindmap: true })],
                  [`Comments ${openCount}`, () => setCommentsPanel((o) => !o)],
                  ["Vote", toggleVoting],
                  ...exports.map(([label, fn]) => [`Export ${label}`, () => runExport(fn)] as const),
                  ["Delete board", removeBoard],
                ] as const
              ).map(([label, fn]) => (
                <button
                  key={label}
                  role="menuitem"
                  className={label === "Delete board" ? "danger" : undefined}
                  onClick={() => {
                    setMoreOpen(false);
                    fn();
                  }}
                >
                  {label}
                </button>
              ))}
            </div>
          )}
        </span>
        <input
          ref={imageInput}
          type="file"
          hidden
          accept="image/png,image/jpeg,image/gif,image/webp"
          aria-label="Add an image to the board"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = "";
            if (f) void placeImage(f);
          }}
        />
      </div>
    </div>
  );
}
