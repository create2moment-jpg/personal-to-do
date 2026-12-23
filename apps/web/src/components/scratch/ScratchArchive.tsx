import { ArchiveRestore, Search, Trash2 } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { type PadSummary, ScratchHttpError, type TrashedPad, archivedPads, deleteForever, emptyTrash, scratchApi, trashedPads } from "../../lib/scratchApi";
import { padLabel } from "../../lib/scratchClean";
import type { ScratchStore } from "../../lib/scratchStore";
import { errorText } from "../../lib/errors";
import { ConfirmDialog } from "../ConfirmDialog";
import { tryUndo } from "../../lib/tryUndo";

const day = (iso: string | null) => (iso ? new Date(iso).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" }) : "");

/** Closed pads (search, open again, delete) and "Recently deleted" (bring back, or delete forever). Nothing here expires. */
export function ScratchArchive({ store, onOpened }: { store: ScratchStore; onOpened: () => void }) {
  const [tab, setTab] = useState<"archive" | "deleted">("archive");
  const [q, setQ] = useState("");
  const [items, setItems] = useState<PadSummary[] | null>(null);
  const [total, setTotal] = useState(0);
  const [deleted, setDeleted] = useState<TrashedPad[] | null>(null);
  const [trash, setTrash] = useState({ total: 0, snapshot: "" }); // what "Empty" names: the count and time of the list shown
  const [failed, setFailed] = useState("");
  const seq = useRef(0); // a slow answer to an earlier search never replaces the newer one
  const [sure, setSure] = useState<{ id: string | null; name: string } | null>(null); // delete forever: one pad, or all (id null)

  const load = useCallback(async () => {
    const mine = ++seq.current;
    try {
      setFailed("");
      const [a, t] = await Promise.all([archivedPads(q), trashedPads()]);
      if (mine !== seq.current) return;
      setItems(a.items);
      setTotal(a.total);
      setDeleted(t.items);
      setTrash({ total: t.total, snapshot: t.snapshot });
    } catch (e) {
      if (mine === seq.current) setFailed(errorText(e));
    }
  }, [q]);

  const more = async (what: "archive" | "deleted") => {
    try {
      if (what === "archive") {
        const last = items?.[items.length - 1];
        const a = await archivedPads(q, last?.archived_at ? { at: last.archived_at, id: last.id } : undefined);
        setItems((cur) => [...(cur ?? []), ...a.items.filter((x) => !cur?.some((y) => y.id === x.id))]);
        setTotal(a.total);
      } else {
        const last = deleted?.[deleted.length - 1];
        const t = await trashedPads(last?.deleted_at ? { at: last.deleted_at, id: last.id } : undefined);
        setDeleted((cur) => [...(cur ?? []), ...t.items.filter((x) => !cur?.some((y) => y.id === x.id))]);
        setTrash({ total: t.total, snapshot: trash.snapshot });
      }
    } catch (e) {
      toast.error(errorText(e));
    }
  };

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
      toast("Moved to Recently deleted", { action: { label: "Undo", onClick: () => tryUndo(() => scratchApi.restore(p.id).then((r) => store.adopt(r)).then(() => { onOpened(); })) } });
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
      if (id) await deleteForever(id, deleted?.find((p) => p.id === id)?.deleted_at ?? null);
      else await emptyTrash(trash.snapshot, trash.total);
      setSure(null);
      void load();
    } catch (e) {
      setSure(null);
      void load(); // show what is there now
      if (e instanceof ScratchHttpError && e.status === 409) toast("Recently deleted changed since you looked, so nothing was removed. Check the list and try again.");
      else toast.error(errorText(e));
    }
  };

  return (
    <div className="scratch-archive">
      <div className="scratch-archive-head">
        <div className="segmented" role="tablist" aria-label="Closed pads">
          <button type="button" role="tab" aria-selected={tab === "archive"} className={tab === "archive" ? "active" : ""} onClick={() => setTab("archive")}>
            Archive{items ? ` (${total})` : ""}
          </button>
          <button type="button" role="tab" aria-selected={tab === "deleted"} className={tab === "deleted" ? "active" : ""} onClick={() => setTab("deleted")}>
            Recently deleted{deleted ? ` (${trash.total})` : ""}
          </button>
        </div>
        {tab === "archive" && (
          <label className="scratch-search">
            <Search aria-hidden />
            <input className="input" type="search" placeholder="Search closed pads" aria-label="Search closed pads" value={q} onChange={(e) => setQ(e.target.value)} />
          </label>
        )}
        {tab === "deleted" && deleted && deleted.length > 0 && (
          <button type="button" className="btn sm danger" onClick={() => setSure({ id: null, name: `all ${trash.total} pad${trash.total === 1 ? "" : "s"}` })}>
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
          {items && items.length < total && (
            <li className="scratch-more">
              <button type="button" className="btn sm" onClick={() => void more("archive")}>
                Show more ({total - items.length} left)
              </button>
            </li>
          )}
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
          {deleted && deleted.length < trash.total && (
            <li className="scratch-more">
              <button type="button" className="btn sm" onClick={() => void more("deleted")}>
                Show more ({trash.total - deleted.length} left)
              </button>
            </li>
          )}
        </ul>
      )}
      <ConfirmDialog open={sure !== null} title="Delete forever?" confirmLabel="Delete forever" danger onConfirm={() => forever(sure?.id ?? null)} onClose={() => setSure(null)}>
        {sure?.name} will be removed for good. This cannot be undone.
      </ConfirmDialog>
    </div>
  );
}
