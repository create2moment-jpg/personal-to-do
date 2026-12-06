import { useQuery, useQueryClient } from "@tanstack/react-query";
import { RotateCcw, Trash2, X } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { useUi } from "../lib/ui-store";
import { relativeTime } from "../lib/util";
import { Sheet } from "./primitives";

/** Deleted notes wait here for 30 days: restore one (same note, same history) or remove it for good. */
export function NoteTrashButton() {
  const [open, setOpen] = useState(false);
  const qc = useQueryClient();
  const ui = useUi();
  const { data: deleted = [] } = useQuery({ queryKey: ["note-trash"], queryFn: api.deletedNotes, enabled: open });
  const refresh = () => {
    for (const k of ["note-trash", "notes", "note-titles", "note-graph", "note-connections"]) void qc.invalidateQueries({ queryKey: [k] });
  };
  return (
    <>
      <button className="btn sm ghost" aria-label="Deleted notes" title="Deleted notes (kept for 30 days)" onClick={() => setOpen(true)}>
        <Trash2 />
      </button>
      <Sheet open={open} onClose={() => setOpen(false)} label="Deleted notes">
        <div className="sheet-head">
          <Trash2 size={16} />
          <strong style={{ fontWeight: 600 }}>Deleted notes</strong>
          <span className="faint" style={{ fontSize: "0.8571rem" }}>
            kept for 30 days, then removed for good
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
                    await api.purgeDeletedNote(n.id);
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
