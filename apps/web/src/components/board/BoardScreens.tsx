import { ArrowLeft, Lock, LockOpen, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { mendArrow } from "../../lib/boardArrows";
import { CHUNK, patchOf, saveOutbox } from "../../lib/boardSync";
import { ensureUnlocked, requestUnlock } from "../../lib/lock";
import type { Board } from "./types";

/** The board was deleted, here or elsewhere: bring it back, or save what is on screen as a new board. */
export function DeletedBoardScreen({ board }: { board: Board }) {
  const { boardId, ui, qc, meta, flushDraftsRef, itemsRef, goneForGood, pendingBox, lockedRef, goneCopy, sync, leaveToBoards, bringBack } = board;
  return (
    <div className="locked-panel" role="alert" aria-label="Board deleted">
      <Trash2 size={28} />
      <h2>This board was deleted</h2>
      <p className="faint">
        {goneForGood
          ? "It was deleted for good in another tab or on another device. Your changes here are kept; “Restore as a new board” saves them in a new board."
          : meta?.locked
            ? "It was deleted in another tab or on another device. Your changes here are kept in this page only, not in the browser, because the board is locked. Bring the board back to save them."
            : "It was deleted in another tab or on another device. Your changes here are kept; bring the board back to save them."}
      </p>
      <div style={{ display: "flex", gap: 8 }}>
        <button
          className="btn ghost"
          onClick={() => {
            if (!lockedRef.current) saveOutbox(boardId, null);
            leaveToBoards();
          }}
        >
          <ArrowLeft /> All boards
        </button>
        {!goneForGood && (
          <button className="btn primary" onClick={() => void bringBack()}>
            <RotateCcw /> Restore this board
          </button>
        )}
        {(itemsRef.current.length > 0 || goneCopy.current.length > 0 || !!pendingBox.current?.up.length) && (
          <button
            className="btn"
            onClick={async () => {
              try {
                flushDraftsRef.current(); // a text box that was open when the board went
                if (lockedRef.current && !(await ensureUnlocked())) return;
                const nb = await api.createBoard({ title: `${meta?.title ?? "Board"} (restored)` });
                if (lockedRef.current) await api.lockBoard(nb.id); // the copy of a locked board is locked before any text goes in
                const whole = [...(itemsRef.current.length ? itemsRef.current : goneCopy.current.length ? goneCopy.current : (pendingBox.current?.up ?? []).map((u) => u.item))].sort((a, b) => (a.kind === "connector" ? 1 : 0) - (b.kind === "connector" ? 1 : 0)).map((i, _n, all) => patchOf({ ...mendArrow(i, new Map(i.kind === "connector" ? all.map((x) => [x.id, x]) : [])), updated_at: undefined }, undefined));
                for (let n = 0; n < whole.length; n += CHUNK) await api.boardChanges(nb.id, whole.slice(n, n + CHUNK), []);
                saveOutbox(boardId, null);
                if (lockedRef.current) {
                  // the new board has it all: nothing of the old one waits in this page any more
                  pendingBox.current = null;
                  sync.up = new Set();
                  sync.del = new Set();
                }
                void qc.invalidateQueries({ queryKey: ["boards"] });
                ui.navigate("boards", nb.id);
              } catch (e) {
                toast.error("Could not restore the board", { description: (e as Error).message });
              }
            }}
          >
            Restore as a new board
          </button>
        )}
      </div>
    </div>
  );
}

/** The board is locked: ask for the password. */
export function LockedBoardScreen({ board }: { board: Board }) {
  const { load, leaveToBoards } = board;
  return (
    <div className="locked-panel" role="region" aria-label="Locked board">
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
