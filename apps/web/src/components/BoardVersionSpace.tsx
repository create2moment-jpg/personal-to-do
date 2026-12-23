import { useQuery, useQueryClient } from "@tanstack/react-query";
import { History } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { ConfirmDialog } from "./ConfirmDialog";

const AGES: [number, string][] = [
  [30, "30 days"],
  [90, "3 months"],
  [180, "6 months"],
  [365, "1 year"],
];
const size = (b: number) => (b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${b ? Math.max(1, Math.round(b / 1024)) : 0} KB`);
const count = (n: number) => `${n} version${n === 1 ? "" : "s"}`;

/** Settings → Backup & Data: what the earlier versions of boards hold, and removing old ones when asked (never by itself). */
export function BoardVersionSpace() {
  const qc = useQueryClient();
  const [days, setDays] = useState(90);
  /** The moment is fixed when the question is asked: what is removed is what was counted. */
  const [asking, setAsking] = useState<{ before: string; n: number; bytes: number; locked: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const { data, error } = useQuery({ queryKey: ["board-version-space"], queryFn: () => api.boardVersionSpace() });
  const ask = async () => {
    const before = new Date(Date.now() - days * 86_400_000).toISOString();
    try {
      const r = await api.boardVersionSpace(before);
      if (r.old_count) setAsking({ before, n: r.old_count, bytes: r.old_bytes, locked: r.old_locked });
      else toast("Nothing to remove", { description: r.old_locked ? `${count(r.old_locked)} that old belong to locked boards: unlock first.` : "No version without a name is that old." });
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  const remove = async () => {
    if (!asking) return;
    setBusy(true);
    try {
      const r = await api.removeBoardVersions(asking.before);
      setAsking(null);
      toast.success(`Removed ${count(r.removed)}`);
      void qc.invalidateQueries({ queryKey: ["board-version-space"] });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <section className="card settings-section" aria-label="Earlier versions of boards">
      <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <History size={16} /> Earlier versions of boards
      </h3>
      <p>A board keeps a version by itself before larger changes, and when you name one. None is ever removed by itself. The pictures in them are kept too.</p>
      <div data-testid="version-space" style={{ marginBottom: 8 }}>
        {error ? `Could not be read: ${(error as Error).message}` : !data ? "…" : data.count ? `${count(data.count)}, ${size(data.bytes)}.` : "None yet."}
      </div>
      {!!data?.count && (
        <div className="setting-row">
          <label htmlFor="version-age">Remove those without a name that are older than</label>
          <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <select id="version-age" className="select" value={days} onChange={(e) => setDays(Number(e.target.value))}>
              {AGES.map(([d, label]) => (
                <option key={d} value={d}>
                  {label}
                </option>
              ))}
            </select>
            <button type="button" className="btn" onClick={() => void ask()}>
              Remove…
            </button>
          </div>
        </div>
      )}
      <ConfirmDialog open={!!asking} title={`Remove ${count(asking?.n ?? 0)}?`} confirmLabel="Remove" danger busy={busy} onClose={() => setAsking(null)} onConfirm={remove}>
        <p style={{ margin: 0 }}>
          They hold {size(asking?.bytes ?? 0)} and cannot be brought back afterwards. Versions with a name stay, and so do your boards as they are now.
          {asking?.locked ? ` ${count(asking.locked)} of locked boards stay as well, because the lock is closed.` : ""}
        </p>
      </ConfirmDialog>
    </section>
  );
}
