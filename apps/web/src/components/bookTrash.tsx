import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api, type TrashedNode } from "../lib/api";
import { useUi } from "../lib/ui-store";
import { emptiedMessage } from "../lib/trashToast";
import { relativeTime } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";
import { Sheet } from "./primitives";

const PAGE = 50;

/**
 * Deleted Prompt Book pages (and sections, chapters) stay here until you empty the trash: restore one with its history, or
 * remove it for good. The list and "Empty trash" are for THIS book only; pages whose whole book was deleted are listed
 * apart ("From deleted books") so they can still be seen, restored (into a book called "Recovered pages") or removed.
 */
export function BookTrashButton({ bookId }: { bookId: string | null }) {
  const [open, setOpen] = useState(false);
  const [emptying, setEmptying] = useState<"book" | "orphaned" | null>(null);
  const [limit, setLimit] = useState(PAGE);
  const qc = useQueryClient();
  const ui = useUi();
  // always the list as it is now (a delete or Undo just changed it)
  const mine = useQuery({ queryKey: ["book-trash", bookId, limit], queryFn: () => api.deletedNodes({ bookId: bookId ?? undefined, limit }), enabled: open && !!bookId, staleTime: 0, refetchOnMount: "always", placeholderData: keepPreviousData });
  const lost = useQuery({ queryKey: ["book-trash", "orphaned", limit], queryFn: () => api.deletedNodes({ orphaned: true, limit }), enabled: open, staleTime: 0, refetchOnMount: "always", placeholderData: keepPreviousData });
  const deleted = bookId ? (mine.data?.items ?? []) : [];
  const total = bookId ? (mine.data?.total ?? 0) : 0;
  const snapshot = bookId ? (mine.data?.snapshot ?? "") : "";
  const orphans = lost.data?.items ?? [];
  const orphanTotal = lost.data?.total ?? 0;
  const orphanSnapshot = lost.data?.snapshot ?? "";
  const refresh = () => {
    for (const k of ["book-trash", "book-tree", "books"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  const row = (n: TrashedNode) => (
    <div key={n.id} className="trash-row">
      <span className="trash-title">
        {n.title}
        <span className="faint">
          {n.kind === "page" ? "" : ` · ${n.kind} with its pages`} · deleted {relativeTime(n.deleted_at)}
        </span>
      </span>
      <button
        className="btn sm"
        aria-label={`Restore “${n.title}”`}
        onClick={async () => {
          try {
            const back = await api.restoreDeletedNode(n.id);
            refresh();
            toast.success(`Restored “${back.title}”`);
            setOpen(false);
            if (n.kind === "page") ui.navigate("book", back.id);
          } catch (e) {
            toast.error((e as Error).message);
          }
        }}
      >
        <RotateCcw /> Restore
      </button>
      <button
        className="btn sm ghost danger"
        aria-label={`Delete “${n.title}” for good`}
        onClick={async () => {
          if (!confirm(`Delete “${n.title}” for good? Its version history goes too.`)) return;
          try {
            await api.purgeDeletedNode(n.id, n.deleted_at);
            refresh();
          } catch (e) {
            toast.error((e as Error).message);
          }
        }}
      >
        <Trash2 />
      </button>
    </div>
  );
  const emptyingOrphans = emptying === "orphaned";
  const shown = emptyingOrphans ? orphanTotal : total;
  return (
    <>
      <button className="btn sm ghost" aria-label="Deleted pages" title="Deleted pages (kept until you empty the trash)" onClick={() => setOpen(true)}>
        <Trash2 />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} label="Deleted pages">
        <div className="sheet-head">
          <Trash2 size={16} />
          <strong style={{ fontWeight: 600 }}>Deleted pages</strong>
          <span className="faint" style={{ fontSize: "0.8571rem" }}>
            kept until you empty the trash
          </span>
          <button className="btn icon ghost" style={{ marginLeft: "auto" }} aria-label="Close" onClick={() => setOpen(false)}>
            <X />
          </button>
        </div>
        <div className="trash-list">
          {deleted.length === 0 && orphanTotal === 0 && <p className="faint">Nothing deleted lately.</p>}
          {deleted.map(row)}
        </div>
        {deleted.length < total && (
          <div className="trash-foot">
            <span className="faint">
              Showing {deleted.length} of {total}
            </span>
            <button className="btn sm" onClick={() => setLimit((l) => l + PAGE)}>
              Show more
            </button>
          </div>
        )}
        {deleted.length > 0 && (
          <div className="trash-foot">
            <button className="btn sm ghost danger" onClick={() => setEmptying("book")}>
              <Trash2 /> Empty trash
            </button>
          </div>
        )}
        {orphanTotal > 0 && (
          <>
            <div className="sheet-head">
              <strong style={{ fontWeight: 600 }}>From deleted books</strong>
              <span className="faint" style={{ fontSize: "0.8571rem" }}>
                restoring puts a page in “Recovered pages”
              </span>
            </div>
            <div className="trash-list">{orphans.map(row)}</div>
            {orphans.length < orphanTotal && (
              <div className="trash-foot">
                <span className="faint">
                  Showing {orphans.length} of {orphanTotal}
                </span>
                <button className="btn sm" onClick={() => setLimit((l) => l + PAGE)}>
                  Show more
                </button>
              </div>
            )}
            <div className="trash-foot">
              <button className="btn sm ghost danger" onClick={() => setEmptying("orphaned")}>
                <Trash2 /> Remove these
              </button>
            </div>
          </>
        )}
      </Sheet>
      <ConfirmDialog
        open={emptying !== null}
        title={emptyingOrphans ? "Remove the pages of deleted books?" : "Empty the trash?"}
        confirmLabel={emptyingOrphans ? "Remove them" : "Empty trash"}
        onClose={() => setEmptying(null)}
        onConfirm={() =>
          void api
            .emptyBookTrash(emptyingOrphans ? { orphaned: true, until: orphanSnapshot, expect: shown } : { bookId: bookId ?? undefined, until: snapshot, expect: shown })
            .then((r) => {
              refresh();
              toast.success(emptiedMessage(r, "page", "pages"));
            })
            .catch((e: Error) => {
              refresh();
              toast.error(e.message);
            })
        }
      >
        {emptyingOrphans ? `The ${shown} ${shown === 1 ? "entry" : "entries"} from deleted books` : `Everything in this book’s trash (${shown} ${shown === 1 ? "entry" : "entries"})`} will be removed for good, with its version history.
        Other books are not touched. This can’t be undone.
      </ConfirmDialog>
    </>
  );
}
