import { keyHint } from "../../lib/keymap";
import type { QueryClient } from "@tanstack/react-query";
import { tryUndo } from "../../lib/tryUndo";
import { ArrowLeft, Copy, Download, History, Lock, LockOpen, MessageSquare, MoreHorizontal, Presentation, ScreenShare, Search, SquarePlus, Trash2, Vote } from "lucide-react";
import { useContext, useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { type BoardMeta, openComments } from "../../lib/board";
import { offerBoardCommands } from "../../lib/boardCommands";
import { loadGone } from "../../lib/boardGone";
import { ConfirmDialog } from "../ConfirmDialog";
import { ensureUnlocked, lockedPicturesNote } from "../../lib/lock";
import { cx } from "../../lib/util";
import { openShare } from "../../lib/shareView";
import { useKeptField } from "../../lib/useKeptField";
import { restoreBoard } from "../boardTrash";
import { FromNote } from "../drawing/FromNote";
import { InPlace } from "../drawing/inPlace";
import { BarMenu } from "./BarMenu";
import { DrawButton } from "./draw/DrawPanel";
import { IdeasButton } from "./outcome/IdeasPanel";
import { insertItems } from "./InsertMenu";
import { setOutcome } from "./outcome/store";
import { SlidesButton } from "./slides/SlidesPanel";
import { EXPORTS, NOTES_EXPORTS } from "./tools";
import type { LoadedBoard } from "./types";
import "../../styles/board-bar.css";

/** Delete a board now (it waits in "Recently deleted" until you delete it for good); the toast's Undo brings it back. */
export async function deleteBoardWithUndo(qc: QueryClient, id: string, title: string): Promise<boolean> {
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
      onClick: () => tryUndo(() => restoreBoard(qc, id), "Could not restore the board"),
    },
  });
  return true;
}

/** The board's name, saved when you leave it. */
function BoardTitle({ boardId, title, locked, onSaved }: { boardId: string; title: string; locked: boolean; onSaved: (title: string) => void }) {
  // saved when left or with Enter, never at a pause: each save renames the links in notes
  const field = useKeptField("board.title", boardId, title, { required: true, hold: true, secret: locked, onSaved });
  return (
    <input
      className="board-title"
      aria-label="Board title"
      ref={field.ref}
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
    boardId, ui, qc, meta, setMeta, items, refs, imageInput, saveState, commentsPanel, setCommentsPanel, voting, finder, setFinder,
    exportOpen, setExportOpen, moreOpen, setMoreOpen, startPresent, lockedRef, load, settle, leaveToBoards, reofferSoon, toggleVoting,
    placeImage, askLeaving, versionsOpen, setVersionsOpen,
  } = board;
  const inPlace = useContext(InPlace);
  const openCount = openComments(items).length;
  const exports = !meta.locked && items.some((i) => i.kind === "frame" && i.style.notes) ? [...EXPORTS, ...NOTES_EXPORTS] : EXPORTS;
  const copyLink = async () => {
    await navigator.clipboard.writeText(`[[board:${meta.title}]]`).catch(() => undefined);
    toast.success("Link copied", { description: `Paste [[board:${meta.title}]] into any note.` });
  };
  const [staysReadable, setStaysReadable] = useState<Awaited<ReturnType<typeof api.boardCopies>>>([]);
  const toggleLock = async (asked = false) => {
    await settle();
    if (!meta.locked && loadGone(boardId).length) {
      // their text is stored readable in this browser: decide about it first, then nothing readable stays behind
      toast.error("Restore or discard the kept text first", { description: "Then lock the board." });
      toast.dismiss(`board-gone-${boardId}`); // it may be up already: offered again, next to the reason
      reofferSoon();
      return;
    }
    if (!meta.locked && !asked) {
      const copies = await api.boardCopies(boardId).catch(() => []);
      if (copies.length) return setStaysReadable(copies); // the lock question says what it does not cover
    }
    setStaysReadable([]);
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
    askLeaving(() => void fn(items, refs, meta.title).catch((e: Error) => toast.error(`Export failed: ${e.message}`)));
  };
  const removeBoard = async () => {
    await settle(); // nothing typed in the last moments is lost if the delete is undone
    if (await deleteBoardWithUndo(qc, boardId, meta.title)) ui.navigate("boards");
  };
  /** The versions are looked at over the board: whatever is open or typed on it is put away first. */
  const showVersions = () => {
    board.flushDraftsRef.current();
    board.setSel(new Set());
    board.setEditing(null);
    board.setCellBoth(null);
    board.setOpenComment(null);
    board.setSteps(null);
    board.setTool("select");
    setFinder(null);
    if (voting) toggleVoting();
    setVersionsOpen(true);
  };
  const find = () => setFinder((f) => (f === null ? "" : null));
  const toggleComments = () => setCommentsPanel((o) => !o);
  const lockName = meta.locked ? "Remove lock" : "Lock";
  // the same entries by name in Ctrl+K ("Draw a diagram" is offered there already)
  useEffect(() =>
    offerBoardCommands(versionsOpen ? [] : [
      { label: "Find on this board", run: () => setFinder("") },
      { label: "Present", run: startPresent },
      { label: "Slides", run: () => board.setSlidesOpen(true) },
      { label: "Ideas", run: () => (setCommentsPanel(false), setOutcome(boardId, { panel: true })) },
      { label: "Comments", run: toggleComments },
      { label: lockName, run: () => void toggleLock() },
      ...exports.map(([label, fn]) => ({ label: `Export ${label}`, run: () => runExport(fn) })),
      ...insertItems(board),
      { label: "Link for a note", run: () => void copyLink() },
      { label: "Share view: only this board", run: () => void openShare(boardId) },
      { label: "Vote", run: toggleVoting },
      { label: "Earlier versions", run: showVersions },
      { label: "Delete board", run: () => void removeBoard() },
    ]),
  );
  return (
    <div className="board-top">
      <button className="btn icon sm ghost" aria-label={inPlace ? "Back to the note" : "All boards"} title={inPlace ? "Back to the note — Esc" : undefined} onClick={() => leaveToBoards()}>
        <ArrowLeft />
      </button>
      <BoardTitle boardId={boardId} title={meta.title} locked={!!meta.locked} onSaved={(title) => setMeta({ ...meta, title })} />
      <FromNote boardId={boardId} />
      <span className={cx("board-save", saveState)} role="status" aria-live="polite">
        {saveState === "saved" ? "Saved" : saveState === "saving" ? "Saving…" : saveState === "dirty" ? "Unsaved changes…" : "Not saved"}
      </span>
      <div className="board-actions">
        <button className="btn icon sm ghost" aria-label="Find" aria-pressed={finder !== null} title={`Find on this board${keyHint("board.find")}`} onClick={find}>
          <Search />
        </button>
        <span className="bar-split">
          <button className="btn sm ghost" aria-label="Present" title="Present: each frame becomes a slide (← → to move, G for all slides, Z to zoom, S for the presenter window, P for the pointer, B for a black screen, Esc to stop)" onClick={startPresent}>
            <Presentation /> <span className="lbl">Present</span>
          </button>
          <SlidesButton board={board} />
        </span>
        <DrawButton board={board} />
        <IdeasButton board={board} />
        <button className="btn sm ghost" aria-label={openCount ? `Comments ${openCount}` : "Comments"} aria-pressed={commentsPanel} title="Your review comments on this board" onClick={toggleComments}>
          <MessageSquare /> <span className="lbl">Comments</span>
          {openCount > 0 && <span className="bar-count">{openCount}</span>}
        </button>
        <button className={cx("btn icon sm ghost", meta.locked && "locked")} aria-label={lockName} title={meta.locked ? "Locked. Remove the lock: store this board unencrypted again" : "Not locked. Lock: encrypt this board's text and pictures with your lock password; it is left out of search"} onClick={() => void toggleLock()}>
          {meta.locked ? <Lock /> : <LockOpen />}
        </button>
        <BarMenu menu="Export" className="btn sm ghost" aria-label="Export" title="Download the board" open={exportOpen} setOpen={setExportOpen} items={exports.map(([label, fn]) => ({ label, run: () => runExport(fn) }))}>
          <Download /> <span className="lbl">Export</span>
        </BarMenu>
        <BarMenu
          menu="More board actions"
          className="btn sm ghost"
          aria-label="More board actions"
          title="More board actions"
          open={moreOpen}
          setOpen={setMoreOpen}
          items={[
            { label: "Share view: only this board", run: () => void openShare(boardId), icon: <ScreenShare /> },
            { label: "Share view: new empty board", run: () => void openShare(null), icon: <SquarePlus /> },
            { label: "Link for a note", run: () => void copyLink(), icon: <Copy />, apart: true },
            { label: "Vote", run: toggleVoting, icon: <Vote />, checked: voting },
            { label: "Earlier versions", run: showVersions, icon: <History /> },
            { label: "Delete board", run: () => void removeBoard(), icon: <Trash2 />, danger: true, apart: true },
          ]}
        >
          <MoreHorizontal /> <span className="lbl">More</span>
        </BarMenu>
        <ConfirmDialog open={staysReadable.length > 0} title="Lock this board?" confirmLabel="Lock" onClose={() => setStaysReadable([])} onConfirm={() => void toggleLock(true)}>
          <span>What was made from it stays readable:</span>
          <span className="board-copies">
            {staysReadable.map((c) => (
              <button key={c.id} type="button" className="btn sm" title={`Open “${c.title}”`} onClick={() => (setStaysReadable([]), ui.navigate("boards", c.id))}>
                {c.title}
              </button>
            ))}
          </span>
        </ConfirmDialog>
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
