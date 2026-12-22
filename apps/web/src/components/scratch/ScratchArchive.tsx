import { ArchiveRestore, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { type PadSummary, type TrashedPad, archivedPads, deleteForever, emptyTrash, scratchApi, trashedPads } from "../../lib/scratchApi";
import { padLabel } from "../../lib/scratchClean";
import type { ScratchStore } from "../../lib/scratchStore";
import { errorText } from "../../lib/errors";
import { ConfirmDialog } from "../ConfirmDialog";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** Closed pads (search, open again, delete) and "Recently deleted" (bring back, or delete forever). Nothing here expires. */
export function ScratchArchive({ store, onOpened }: { store: ScratchStore; onOpened: () => void }) {
  const [tab, setTab] = useState<"archive" | "deleted">("archive");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<PadSummary[] | null>(null);
  const [deleted, setDeleted] = useState<TrashedPad[] | null>(null);
  const [failed, setFailed] = useState("");
  const [sure, setSure] = useState<{ id: string | null; name: string } | null>(null); // delete forever: one pad, or all (id null)

  const load = useCallback(async () => {
    try {
      setFailed("");
      setItems(await archivedPads(q));
      setDeleted(await trashedPads());
    } catch (e) {
      setFailed(errorText(e));
    }
  }, [q]);

  useEffect(() => {
    const t = setTimeout(() => void load(), q ? 150 : 0);
    return () => clearTimeout(t);
  }, [load, q]);

  const open = async (id: string) => {
    try {
      store.adopt(await scratchApi.unarchive(id));
      onOpened();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const remove = async (p: PadSummary) => {
    try {
      await scratchApi.remove(p.id);
      void load();
      toast("Moved to Recently deleted", { action: { label: "Undo", onClick: () => void scratchApi.restore(p.id).then((r) => store.adopt(r)).then(() => { onOpened(); }).catch((e) => toast.error(errorText(e))) } });
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const bring = async (id: string) => {
    try {
      store.adopt(await scratchApi.restore(id));
      onOpened();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const forever = async (id: string | null) => {
    try {
      if (id) await deleteForever(id);
      else await emptyTrash();
      setSure(null);
      void load();
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  return (
    <div className="scratch-archive">
      <div className="scratch-archive-head">
        <div className="segmented" role="tablist" aria-label="Closed pads">
          <button type="button" role="tab" aria-selected={tab === "archive"} className={tab === "archive" ? "active" : ""} onClick={() => setTab("archive")}>
            Archive{items ? ` (${items.length})` : ""}
          </button>
          <button type="button" role="tab" aria-selected={tab === "deleted"} className={tab === "deleted" ? "active" : ""} onClick={() => setTab("deleted")}>
            Recently deleted{deleted ? ` (${deleted.length})` : ""}
          </button>
        </div>
        {tab === "archive" && (
          <label className="scratch-search">
            <Search aria-hidden />
            <input className="input" type="search" placeholder="Search closed pads" aria-label="Search closed pads" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        )}
        {tab === "deleted" && deleted && deleted.length > 0 && (
          <button type="button" className="btn sm danger" onClick={() => setSure({ id: null, name: `all ${deleted.length} pad${deleted.length === 1 ? "" : "s"}` })}>
            Empty
          </button>
        )}
      </div>
      {failed && <p className="scratch-note" role="alert">{failed}</p>}
      {tab === "archive" && (
        <ul className="scratch-list" aria-label="Archived pads">
          {items?.length === 0 && <li className="faint scratch-empty">{q ? "No closed pad has that text." : "Pads you close are kept here."}</li>}
          {items?.map((p) => (
            <li key={p.id}>
              <button type="button" className="scratch-item" onClick={() => void open(p.id)} title="Open again">
                <strong>{padLabel(p.title, p.preview, 60)}</strong>
                <span className="faint">{p.preview.replace(/\s+/g, " ").slice(0, 110)}</span>
                <small className="faint">Closed {day(p.archived_at)}</small>
              </button>
              <button type="button" className="btn ghost icon sm" aria-label={`Open ${padLabel(p.title, p.preview)} again`} title="Open again" onClick={() => void open(p.id)}>
                <ArchiveRestore />
              </button>
              <button type="button" className="btn ghost icon sm" aria-label={`Delete ${padLabel(p.title, p.preview)}`} title="Delete" onClick={() => void remove(p)}>
                <Trash2 />
              </button>
            </li>
          ))}
        </ul>
      )}
      {tab === "deleted" && (
        <ul className="scratch-list" aria-label="Recently deleted pads">
          {deleted?.length === 0 && <li className="faint scratch-empty">Nothing deleted. A deleted pad stays here until you delete it forever.</li>}
          {deleted?.map((p) => (
            <li key={p.id}>
              <div className="scratch-item static">
                <strong>{padLabel(p.title, p.preview, 60)}</strong>
                <span className="faint">{p.preview.replace(/\s+/g, " ").slice(0, 110)}</span>
                <small className="faint">Deleted {day(p.deleted_at)}</small>
              </div>
              <button type="button" className="btn sm" onClick={() => void bring(p.id)}>
                Bring back
              </button>
              <button type="button" className="btn sm danger" onClick={() => setSure({ id: p.id, name: `“${padLabel(p.title, p.preview, 40)}”` })}>
                Delete forever
              </button>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog open={sure !== null} title="Delete forever?" confirmLabel="Delete forever" danger onConfirm={() => forever(sure?.id ?? null)} onClose={() => setSure(null)}>
        {sure?.name} will be removed for good. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}
