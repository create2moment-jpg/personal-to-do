import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { invalidateTime } from "../lib/queries";
import type { IcsImportResult } from "../lib/types";
import { ConfirmDialog } from "./ConfirmDialog";

interface Pending {
  filename: string;
  content: string;
  removable: IcsImportResult["removable"];
}

const EVENT = "ppos-calendar-removals";

/** After an import: the file no longer lists some future meetings — ask before removing them. */
export function askToRemoveMissing(p: Pending) {
  window.dispatchEvent(new CustomEvent<Pending>(EVENT, { detail: p }));
}

export function CalendarRemovalsHost() {
  const qc = useQueryClient();
  const [pending, setPending] = useState<Pending | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    const on = (e: Event) => setPending((e as CustomEvent<Pending>).detail);
    window.addEventListener(EVENT, on);
    return () => window.removeEventListener(EVENT, on);
  }, []);
  const n = pending?.removable.length ?? 0;
  const keeps = pending?.removable.filter((m) => m.keeps_notes).length ?? 0;
  return (
    <ConfirmDialog
      open={pending !== null}
      title={`Remove ${n} meeting${n === 1 ? "" : "s"} that ${n === 1 ? "is" : "are"} no longer in the file?`}
      confirmLabel={`Remove ${n - keeps}${keeps ? ` and mark ${keeps} cancelled` : ""}`}
      danger
      busy={busy}
      onClose={() => setPending(null)}
      onConfirm={async () => {
        if (!pending) return;
        setBusy(true);
        try {
          const r = await api.importCalendar(pending.filename, pending.content, true);
          invalidateTime(qc);
          toast.success(`Removed ${r.cancelled} meeting${r.cancelled === 1 ? "" : "s"}${r.marked_cancelled ? `, marked ${r.marked_cancelled} cancelled` : ""}`, { description: "Meetings you had rated, noted or added people to are kept (shown as cancelled), never deleted." });
          setPending(null);
        } catch (e) {
          toast.error((e as Error).message);
        } finally {
          setBusy(false);
        }
      }}
    >
      <p style={{ margin: 0 }}>
        “{pending?.filename}” was imported before and these <b>future</b> meetings are missing from it now. Past meetings are never touched. Anything you rated, noted or added people to is kept with your notes and shown as cancelled. If this file is just a different date range, keep them.
      </p>
      <ul className="wg-list">
        {pending?.removable.map((m) => (
          <li key={m.id}>
            {new Date(m.start_at).toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} — {m.title}
            {m.keeps_notes && <span className="faint"> — has your notes: kept, marked cancelled</span>}
          </li>
        ))}
      </ul>
      <p style={{ margin: 0 }}>Choosing Cancel keeps them all.</p>
    </ConfirmDialog>
  );
}
