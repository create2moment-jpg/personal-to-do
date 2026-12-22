import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, RotateCcw, Trash2 } from "lucide-react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { BoardMeta } from "../lib/board";
import { clearGone } from "../lib/boardGone";
import { useUi } from "../lib/ui-store";
import { relativeTime } from "../lib/util";

/** Bring a deleted board back (same board, items and pictures). Says so when its name had to change. */
export async function restoreBoard(qc: QueryClient, id: string, quiet = false): Promise<BoardMeta> {
  const back = await api.restoreDeletedBoard(id);
  for (const k of ["board-trash", "boards"]) void qc.invalidateQueries({ queryKey: [k] });
  void qc.invalidateQueries({ queryKey: ["board", id] });
  if (!quiet) toast.success(`Restored “${back.title}”`, back.title.endsWith(" (restored)") ? { description: "Another board already had that name." } : undefined);
  return back;
}

/** "Recently deleted" on the Boards screen. Boards stay here until you delete them for good; nothing is removed by age. */
export function DeletedBoards() {
  const qc = useQueryClient();
  const ui = useUi();
  const { data: deleted = [] } = useQuery({ queryKey: ["board-trash"], queryFn: api.deletedBoards, refetchOnMount: "always" });
  if (deleted.length === 0) return null;
  const refresh = () => {
    for (const k of ["board-trash", "boards"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <section aria-labelledby="board-trash-h" data-testid="board-trash">
      <div className="section-label" id="board-trash-h" style={{ marginTop: 22, display: "flex", alignItems: "center", gap: 8 }}>
        Recently deleted
        <button
          className="btn sm ghost danger"
          style={{ marginLeft: "auto" }}
          onClick={async () => {
            if (!confirm(`Empty the trash? ${deleted.length} board${deleted.length === 1 ? "" : "s"} will be deleted for good, with their items and pictures.`)) return;
            try {
              await api.emptyBoardTrash();
              for (const b of deleted) clearGone(b.id);
              refresh();
            } catch (e) {
              toast.error((e as Error).message);
            }
          }}
        >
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
            <button
              className="btn sm ghost danger"
              aria-label={`Delete “${b.title}” for good`}
              onClick={async () => {
                if (!confirm(`Delete “${b.title}” for good? Its items and pictures go too.`)) return;
                try {
                  await api.purgeDeletedBoard(b.id);
                  clearGone(b.id); // what was kept for it has nowhere to go
                  refresh();
                } catch (e) {
                  toast.error((e as Error).message);
                }
              }}
            >
              <Trash2 />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
