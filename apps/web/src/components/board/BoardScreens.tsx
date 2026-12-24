import { ArrowLeft, Lock, LockOpen, RotateCcw, Trash2 } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { inShareView, SHARE } from "../../lib/shareView";
import { LeaveShare } from "../share/ShareBar";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { sayKept } from "../../lib/boardReadable";
import { fillNewBoard, missingPictures } from "../../lib/boardRescue";
import { ensureUnlocked, lockFoundShut, requestUnlock } from "../../lib/lock";
import { useKeyboardFrom } from "../../lib/takenAway";
import { ConfirmDialog } from "../ConfirmDialog";
import type { Board } from "./types";

/** The board was deleted, here or elsewhere: bring it back, or save what is on screen as a new board. */
export function DeletedBoardScreen({ board }: { board: Board }) {
  const { boardId, ui, qc, meta, flushDraftsRef, itemsRef, goneForGood, pendingBox, lockedRef, goneCopy, sync, leaveToBoards, forgetUnsaved, lockUnknown, lookAgain, copyInBrowser, keepCopy, bringBack } = board;
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);
  const [kept, setKept] = useState(true); // this browser has a copy of what is unsaved
  useEffect(() => {
    flushDraftsRef.current();
    setKept(keepCopy());
  }, []); // eslint-disable-line react-hooks/exhaustive-deps
  if (inShareView)
    return (
      <div className="locked-panel" role="alert" aria-label="Board deleted">
        <h2>This board was deleted</h2>
        <p className="faint">It can be brought back in your main window.</p>
        <LeaveShare />
      </div>
    );
  const whole = itemsRef.current.length ? itemsRef.current : goneCopy.current;
  const unsaved = () => [...(pendingBox.current?.up ?? []), ...(pendingBox.current?.del ?? []), ...sync.up, ...sync.del].length > 0;
  const onlyEdited = !whole.length && !!pendingBox.current?.up.length;
  /** `chosen`: locked or not, when it is not known what the deleted board was. */
  const saveAsNew = async (chosen?: "locked" | "open") => {
    setBusy(true);
    let made = "";
    try {
      flushDraftsRef.current(); // a text box that was open when the board went
      // asked now: it may have been locked, here or elsewhere, since this page last saw it
      const now = await lookAgain();
      if (now.lockUnknown && !lockedRef.current && !chosen) return void toast("Choose how the new board is made", { description: "This page can’t tell whether the deleted board was locked." });
      const seal = lockedRef.current || chosen === "locked";
      if (seal && !(await ensureUnlocked("The new board is locked too. Enter your password to put your changes on it."))) return;
      const items = itemsRef.current.length ? itemsRef.current : goneCopy.current.length ? goneCopy.current : (pendingBox.current?.up ?? []).map((u) => u.item);
      const edited = new Set([...sync.up, ...(pendingBox.current?.up ?? []).map((u) => u.item.id)]);
      const nb = await api.createBoard({ title: `${now.board?.title ?? meta?.title ?? "Board"} (restored)`, locked: seal }); // locked in the same step
      made = nb.title;
      const { onStickies, lost } = await fillNewBoard(items, (upserts) => api.boardChanges(nb.id, upserts, []));
      const missing = lost.filter((i) => edited.has(i.id)).length;
      const noFile = await missingPictures(items);
      if (!missing) forgetUnsaved(); // the new board has it all
      if (onStickies.length)
        toast(onStickies.length === 1 ? "One text is on a sticky" : `${onStickies.length} texts are on stickies`, { description: "They were on an arrow, a comment or another item that could not be put on the new board as it was.", duration: 20_000 });
      if (missing)
        toast.warning(missing === 1 ? "One change is not on the new board" : `${missing} changes are not on the new board`, {
          description: `The item could not be put there, for example an arrow between items that are gone. Your changes are still kept in this ${lockedRef.current && !copyInBrowser.current ? "page" : "browser"}: go back to the deleted board to see them.`,
          duration: Infinity,
        });
      if (noFile) toast.warning(noFile === 1 ? "One picture has no file any more" : `${noFile} pictures have no file any more`, { description: noFile === 1 ? "It has its place on the new board, but the picture itself is not on this computer." : "They have their places on the new board, but the pictures themselves are not on this computer.", duration: 20_000 });
      void qc.invalidateQueries({ queryKey: ["boards"] });
      ui.navigate("boards", nb.id);
    } catch (e) {
      toast.error("Could not restore the board", { description: `${(e as Error).message}${made ? ` The new board “${made}” may hold only a part.` : ""} Your changes are still kept here.` });
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="locked-panel" role="alert" aria-label="Board deleted">
      <Trash2 size={28} />
      <h2>This board was deleted</h2>
      <p className="faint">
        It was deleted {goneForGood ? "for good " : ""}in another tab or on another device.{" "}
        {!meta?.locked
          ? kept
            ? "Your changes here are kept."
            : "Your changes here are only in this page: this browser could not keep a copy (its storage is full or blocked, or they are too large)."
          : copyInBrowser.current
            ? "The board is locked, but your changes were kept in this browser before that and can still be read there. They go from it when they are on a board or discarded."
            : "Your changes here are kept in this page only, not in the browser, because the board is locked."}{" "}
        {goneForGood ? "“Restore as a new board” saves them in a new board." : "Bring the board back to save them."}
      </p>
      {lockUnknown && !meta?.locked && (whole.length > 0 || onlyEdited) && <p className="faint">This page can’t tell whether the board was locked. If it was, or if you are not sure, choose the locked new board; it asks for your password.</p>}
      {onlyEdited && <p className="faint">A new board gets only what you changed since the last save, not the whole board: the rest is not in this browser.</p>}
      <div style={{ display: "flex", gap: 8, flexWrap: "wrap", justifyContent: "center" }}>
        <button className="btn ghost" 
          onClick={() => {
            if (unsaved() && keepCopy()) sayKept(boardId, meta, () => ui.navigate("boards", boardId));
            leaveToBoards(); // (what the browser did not take is kept by this page, which says so)
          }}
        >
          <ArrowLeft /> All boards
        </button>
        {!goneForGood && (
          <button className="btn primary" onClick={() => void bringBack()}>
            <RotateCcw /> Restore this board
          </button>
        )}
        {(whole.length > 0 || onlyEdited) &&
          (lockUnknown && !meta?.locked ? (
            <>
              <button className="btn primary" disabled={busy} onClick={() => void saveAsNew("locked")}>
                <Lock /> Restore as a new locked board
              </button>
              <button className="btn" disabled={busy} onClick={() => void saveAsNew("open")}>
                Restore as a new board without a lock
              </button>
            </>
          ) : (
            <button className="btn" disabled={busy} onClick={() => void saveAsNew()}>
              Restore as a new board
            </button>
          ))}
        {unsaved() && (
          <button className="btn ghost" disabled={busy} onClick={() => setAsking(true)}>
            Discard my changes
          </button>
        )}
      </div>
      <ConfirmDialog
        open={asking}
        title="Discard your changes to this board?"
        confirmLabel="Discard"
        danger
        onClose={() => setAsking(false)}
        onConfirm={() => {
          forgetUnsaved();
          leaveToBoards();
        }}
      >
        They were not saved before the board was deleted, and they may be nowhere else. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}

/** The board is locked: ask for the password. */
export function LockedBoardScreen({ board }: { board: Board }) {
  const { load, leaveToBoards } = board;
  const panel = useRef<HTMLDivElement>(null);
  useKeyboardFrom(panel);
  useEffect(() => lockFoundShut(), []);
  if (inShareView) return <LockedInShare load={load} />;
  return (
    <div className="locked-panel" role="region" aria-label="Locked board" ref={panel} tabIndex={-1}>
      <Lock size={28} />
      <h2>Locked board</h2>
      <p className="faint">This board is locked. Its text is encrypted on this computer.</p>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn ghost" onClick={() => leaveToBoards()}>
          <ArrowLeft /> All boards
        </button>
        <button
          className="btn primary"
          onClick={async () => {
            if (await requestUnlock()) await load();
          }}
        >
          <LockOpen /> Unlock
        </button>
      </div>
    </div>
  );
}

/** The board could not be loaded. */
export function BoardLoadErrorScreen({ board }: { board: Board }) {
  const { loadError, setLoadError, load, leaveToBoards } = board;
  if (inShareView)
    return (
      <div className="locked-panel" role="alert" aria-label="Board not loaded">
        <h2>This board could not be loaded</h2>
        <button className="btn primary" onClick={() => void load().catch((e: Error) => setLoadError(e.message))}>
          Try again
        </button>
        <LeaveShare />
      </div>
    );
  return (
    <div className="locked-panel" role="alert" aria-label="Board not loaded">
      <h2>This board could not be loaded</h2>
      <p className="faint">{loadError} Your boards are safe on this computer; this screen only could not reach them.</p>
      <div style={{ display: "flex", gap: 8 }}>
        <button className="btn ghost" onClick={() => leaveToBoards()}>
          <ArrowLeft /> All boards
        </button>
        <button className="btn primary" onClick={() => void load().catch((e: Error) => setLoadError(e.message))}>
          Try again
        </button>
      </div>
    </div>
  );
}

/** The share view asks for no password: unlocked in the main window, the board shows here by itself. */
function LockedInShare({ load }: { load: () => Promise<unknown> }) {
  const qc = useQueryClient();
  const reload = useRef(load);
  reload.current = load;
  useEffect(() => {
    const look = async () => {
      const s = await api.lockStatus().catch(() => null);
      if (!s?.unlocked) return;
      qc.setQueryData(["lock"], s); // else an older "locked" would still be believed
      await reload.current();
    };
    const t = setInterval(() => void look(), 1500);
    return () => clearInterval(t);
  }, [qc]);
  return (
    <div className="locked-panel" role="region" aria-label="Locked board">
      <Lock size={28} />
      <h2>Locked board</h2>
      <p className="faint">{SHARE?.back ? "End the share view to unlock it." : "Unlock it in your main window; it then shows here."}</p>
      <LeaveShare />
    </div>
  );
}
