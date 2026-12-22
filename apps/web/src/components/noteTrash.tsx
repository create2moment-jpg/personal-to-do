import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useUi } from "../lib/ui-store";
import { emptiedMessage } from "../lib/trashToast";
import { relativeTime } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";
import { Sheet } from "./primitives";

const PAGE = 50;

/** Deleted notes stay here until you empty the trash: restore one (same note, same history) or remove it for good. */
export function NoteTrashButton() {
  const [open, setOpen] = useState(false);
  const [emptying, setEmptying] = useState(false);
  const [limit, setLimit] = useState(PAGE);
  const qc = useQueryClient();
  const ui = useUi();
  const { data } = useQuery({ queryKey: ["note-trash", limit], queryFn: () => api.deletedNotes({ limit }), enabled: open, staleTime: 0, placeholderData: keepPreviousData });
  const deleted = data?.items ?? [];
  const total = data?.total ?? 0;
  const snapshot = data?.snapshot ?? "";
  const refresh = () => {
    for (const k of ["note-trash", "notes", "note-titles", "note-graph", "note-connections"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <>
      <button className="btn sm ghost" aria-label="Deleted notes" title="Deleted notes (kept until you empty the trash)" onClick={() => setOpen(true)}>
        <Trash2 />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} label="Deleted notes">
        <div className="sheet-head">
          <Trash2 size={16} />
          <strong style={{ fontWeight: 600 }}>Deleted notes</strong>
          <span className="faint" style={{ fontSize: "0.8571rem" }}>
            kept until you empty the trash
          </span>
          <button className="btn icon ghost" style={{ marginLeft: "auto" }} aria-label="Close" onClick={() => setOpen(false)}>
            <X />
          </button>
        </div>
        <div className="trash-list">
          {deleted.length === 0 && <p className="faint">Nothing deleted lately.</p>}
          {deleted.map((n) => (
            <div key={n.id} className="trash-row">
              <span className="trash-title">
                {n.title}
                <span className="faint"> · deleted {relativeTime(n.deleted_at)}</span>
              </span>
              <button
                className="btn sm"
                onClick={async () => {
                  try {
                    const back = await api.restoreDeletedNote(n.id);
                    refresh();
                    toast.success(`Restored “${back.title}”`);
                    setOpen(false);
                    ui.navigate("notes", back.id);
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
                    await api.purgeDeletedNote(n.id, n.deleted_at);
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
            <button className="btn sm ghost danger" onClick={() => setEmptying(true)}>
              <Trash2 /> Empty trash
            </button>
          </div>
        )}
      </Sheet>
      <ConfirmDialog
        open={emptying}
        title="Empty the trash?"
        confirmLabel="Empty trash"
        onClose={() => setEmptying(false)}
        onConfirm={() =>
          void api
            .emptyNoteTrash(snapshot, total)
            .then((r) => {
              refresh();
              toast.success(emptiedMessage(r, "note", "notes"));
            })
            .catch((e: Error) => {
              refresh();
              toast.error(e.message);
            })
        }
      >
        Everything in the trash ({total} {total === 1 ? "note" : "notes"}) will be removed for good, with its version history. This can’t be undone.
      </ConfirmDialog>
    </>
  );
}
