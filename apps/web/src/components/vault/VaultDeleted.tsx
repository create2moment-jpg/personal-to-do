import { RotateCcw, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { relativeTime } from "../../lib/util";
import { errorText } from "../../lib/errors";
import { type EntrySummary, useVault, vault } from "../../lib/vault";
import { ConfirmDialog } from "../ConfirmDialog";
import { EmptyState } from "../primitives";
import { failed, KINDS } from "./VaultEntry";

/** Everything is kept here until somebody deletes it for good. Nothing goes away by itself. */
export function VaultDeleted() {
  const { deleted } = useVault();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState("");
  const [ask, setAsk] = useState<EntrySummary | null>(null);
  const load = () => {
    setProblem("");
    vault.loadDeleted().catch((e: unknown) => setProblem(errorText(e)));
  };
  useEffect(load, []);
  const run = (id: string, work: Promise<void>, done: string) => {
    setBusy(id);
    void work
      .then(() => toast(done))
      .catch(failed)
      .finally(() => setBusy(""));
  };
  return (
    <section className="vt-entry" aria-label="Recently deleted">
      <header>
        <h2 className="vt-entry-title">Recently deleted</h2>
        <p className="muted">Entries stay here until you delete them for good. Nothing is removed by itself.</p>
      </header>
      {problem ? (
        <p className="vt-warn" role="alert">
          <span>{problem}</span>
          <button type="button" className="btn sm" onClick={load}>
            Try again
          </button>
        </p>
      ) : !deleted ? (
        <p className="faint" role="status">
          Loading…
        </p>
      ) : deleted.length === 0 ? (
        <EmptyState icon={Trash2} title="Nothing deleted" />
      ) : (
        <ul className="vt-rows vt-deleted">
          {deleted.map((e) => {
            const Icon = KINDS[e.kind].icon;
            return (
              <li key={e.id}>
                <span className="vt-tile" aria-hidden>
                  <Icon />
                </span>
                <span className="vt-item-text" translate="no">
                  <span className="vt-item-title">{e.title}</span>
                  <span className="vt-item-sub">
                    {busy === e.id ? "Saving…" : `${KINDS[e.kind].label} · deleted ${relativeTime(e.deleted_at ?? e.updated_at)}`}
                  </span>
                </span>
                <button type="button" className="btn sm" disabled={busy !== ""} onClick={() => run(e.id, vault.restore(e.id), "Restored")}>
                  <RotateCcw /> Restore
                </button>
                <button type="button" className="btn icon ghost sm danger" aria-label="Delete for good" title="Delete for good" disabled={busy !== ""} onClick={() => setAsk(e)}>
                  <Trash2 />
                </button>
              </li>
            );
          })}
        </ul>
      )}
      <ConfirmDialog
        open={ask !== null}
        title="Delete this entry for good?"
        confirmLabel="Delete for good"
        danger
        onClose={() => setAsk(null)}
        onConfirm={() => {
          if (ask) run(ask.id, vault.deleteForever(ask), "Deleted for good");
          setAsk(null);
        }}
      >
        The entry and its history leave the vault. Earlier versions of the vault file and your backups still contain it.
      </ConfirmDialog>
    </section>
  );
}
