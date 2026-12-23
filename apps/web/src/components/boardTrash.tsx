import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, RotateCcw, Trash2 } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { BoardMeta, DeletedBoard } from "../lib/board";
import { clearGone } from "../lib/boardGone";
import { sendLockSignal } from "../lib/lockSignal";
import { useUi } from "../lib/ui-store";
import { relativeTime } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";

/** Bring a deleted board back (same board, items and pictures). Says so when its name had to change. */
export async function restoreBoard(qc: QueryClient, id: string, quiet = false): Promise<BoardMeta> {
  const back = await api.restoreDeletedBoard(id);
  for (const k of ["board-trash", "boards"]) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: ["board", id] });
  if (back.note_locked === "locked") sendLockSignal({ type: "item-locked", kind: "board", id });
  if (back.note_locked) toast.warning(back.note_locked === "locked" ? `Its note is locked, so “${back.title}” is locked too` : `Its note is locked, but “${back.title}” is not`, back.note_locked === "open" ? { description: "Open the lock and lock the board if it should be.", duration: 12_000 } : undefined);
  else if (!quiet) toast.success(`Restored “${back.title}”`, /\(restored( \d+)?\)$/.test(back.title) ? { description: "Another board already had that name." } : undefined);
  return back;
}

/** "Recently deleted" on the Boards screen. Boards stay here until you delete them for good; nothing is removed by age.
 *  Delete forever and Empty trash send exactly the rows on screen (id and deletion time): a board that was restored, changed or
 *  deleted again since is skipped, never removed. */
export function DeletedBoards() {
  const qc = useQueryClient();
  const ui = useUi();
  const { data: deleted = [] } = useQuery({ queryKey: ["board-trash"], queryFn: api.deletedBoards, staleTime: 0, refetchOnMount: "always", refetchOnWindowFocus: true, refetchInterval: () => (document.visibilityState === "visible" ? 8000 : false) });
  const [target, setTarget] = useState<DeletedBoard[] | null>(null);
  const [busy, setBusy] = useState(false);
  if (deleted.length === 0 && !target) return null;
  const refresh = () => {
    for (const k of ["board-trash", "boards"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const purge = async () => {
    if (!target) return;
    setBusy(true);
    try {
      const r = await api.purgeDeletedBoards(target.map((b) => ({ id: b.id, deleted_at: b.deleted_at })));
      for (const id of r.purged) clearGone(id); // only what the server really removed
      if (r.failed) toast.error(`${r.purged.length} deleted, ${r.left} left`, { description: `${r.failed.message} The rest is still in Recently deleted.` });
      if (r.skipped.length)
        toast.warning(`${r.skipped.length} board${r.skipped.length === 1 ? " was" : "s were"} changed since you looked and ${r.skipped.length === 1 ? "was" : "were"} left alone`, { description: "The list is up to date now. Nothing was removed that you did not see." });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
      setTarget(null);
      refresh(); // also after an error: the list may have changed
    }
  };
  const one = target && target.length === 1 ? target[0]! : null;
  return (
    <section aria-labelledby="board-trash-h" data-testid="board-trash">
      <div className="section-label" id="board-trash-h" style={{ marginTop: 22, display: "flex", alignItems: "center", gap: 8 }}>
        Recently deleted
        <button className="btn sm ghost danger" style={{ marginLeft: "auto" }} onClick={() => setTarget(deleted)}>
          <Trash2 /> Empty trash
        </button>
      </div>
      <p className="faint" style={{ margin: "0 0 6px" }}>
        Deleted boards stay here until you delete them for good.
      </p>
      <ul className="trash-list" style={{ listStyle: "none", margin: 0, padding: 0 }}>
        {deleted.map((b) => (
          <li key={b.id} className="trash-row">
            <span className="trash-title">
              {b.locked && <Lock size={13} aria-label="Locked" />} {b.emoji ? `${b.emoji} ` : ""}
              {b.title}
              <span className="faint"> · deleted {relativeTime(b.deleted_at)}</span>
            </span>
            <button
              className="btn sm"
              onClick={async () => {
                try {
                  const back = await restoreBoard(qc, b.id);
                  ui.navigate("boards", back.id);
                } catch (e) {
                  toast.error((e as Error).message);
                  refresh();
                }
              }}
            >
              <RotateCcw /> Restore
            </button>
            <button className="btn sm ghost danger" aria-label={`Delete “${b.title}” for good`} onClick={() => setTarget([b])}>
              <Trash2 />
            </button>
          </li>
        ))}
      </ul>
      <ConfirmDialog open={!!target} title={one ? `Delete “${one.title}” for good?` : "Empty the trash?"} confirmLabel={one ? "Delete for good" : "Empty trash"} danger busy={busy} onClose={() => !busy && setTarget(null)} onConfirm={purge}>
        {one ? "Its items go too. This cannot be undone." : `${target?.length ?? 0} boards will be deleted for good, with their items. This cannot be undone.`}
      </ConfirmDialog>
    </section>
  );
}
