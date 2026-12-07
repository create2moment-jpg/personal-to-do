import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useUi } from "../lib/ui-store";
import { relativeTime } from "../lib/util";
import { Sheet } from "./primitives";

/** Deleted Prompt Book pages (and sections, chapters) wait here for 30 days: restore one with its history, or remove it for good. */
export function BookTrashButton({ bookId }: { bookId: string | null }) {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const ui = useUi();
  const { data: deleted = [] } = useQuery({ queryKey: ["book-trash"], queryFn: api.deletedNodes, enabled: open, staleTime: 0, refetchOnMount: "always" }); // always the list as it is now (a delete or Undo just changed it)
  const mine = deleted.filter((d) => !bookId || d.book_id === bookId);
  const refresh = () => {
    for (const k of ["book-trash", "book-tree"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <>
      <button className="btn sm ghost" aria-label="Deleted pages" title="Deleted pages (kept for 30 days)" onClick={() => setOpen(true)}>
        <Trash2 />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} label="Deleted pages">
        <div className="sheet-head">
          <Trash2 size={16} />
          <strong style={{ fontWeight: 600 }}>Deleted pages</strong>
          <span className="faint" style={{ fontSize: "0.8571rem" }}>
            kept for 30 days, then removed for good
          </span>
          <button className="btn icon ghost" style={{ marginLeft: "auto" }} aria-label="Close" onClick={() => setOpen(false)}>
            <X />
          </button>
        </div>
        <div className="trash-list">
          {mine.length === 0 && <p className="faint">Nothing deleted lately.</p>}
          {mine.map((n) => (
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
                    await api.purgeDeletedNode(n.id);
                    refresh();
                  } catch (e) {
                    toast.error((e as Error).message);
                  }
                }}
              >
                <Trash2 />
              </button>
            </div>
          ))}
        </div>
      </Sheet>
    </>
  );
}
