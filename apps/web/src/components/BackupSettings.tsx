import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, Loader2, Lock, ShieldCheck } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { relativeTime } from "../lib/util";
import "../styles/work-growth.css";

const size = (b: number) => (b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Settings → Backup & restore: back up now (optionally encrypted), daily automatic backups, how to restore. */
export function BackupSettings() {
  const qc = useQueryClient();
  const { data: st } = useQuery({ queryKey: ["backups"], queryFn: api.backups });
  const [passphrase, setPassphrase] = useState("");
  const [encrypt, setEncrypt] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!st) return null;
  const tooShort = encrypt && passphrase.length < 12;

  const backUp = async () => {
    if (tooShort) return toast.error("Use a passphrase of at least 12 characters");
    setBusy(true);
    try {
      const r = await api.backUpNow(encrypt ? passphrase : undefined);
      qc.setQueryData(["backups"], r);
      setPassphrase("");
      toast.success(encrypt ? "Encrypted backup saved" : "Backup saved", { description: `${r.created} · in your data folder's backups` });
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const setAuto = async (enabled: boolean, keep = st.auto.keep) => {
    try {
      qc.setQueryData(["backups"], await api.setAutoBackup(enabled, keep));
    } catch (e) {
      toast.error((e as Error).message);
    }
  };

  return (
    <section className="card settings-section backup-section" aria-label="Backup and restore">
      <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
        <Archive size={16} /> Backup & restore
      </h3>
      <p>
        A backup is one verified file with all your notes, tasks, meetings, documents and settings.{" "}
        {st.last ? (
          <>
            Last backup: <b>{relativeTime(st.last.created_at)}</b> ({st.last.automatic ? "automatic" : "manual"}
            {st.last.encrypted ? ", encrypted" : ""}).
          </>
        ) : (
          <b>You haven't backed up yet.</b>
        )}
      </p>
      <div className="backup-actions">
        <button className="btn primary" disabled={busy || tooShort} onClick={() => void backUp()}>
          {busy ? <Loader2 className="spin" /> : <Archive />} Back up now
        </button>
        <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
          <input type="checkbox" checked={encrypt} onChange={(e) => setEncrypt(e.target.checked)} aria-label="Encrypt with a passphrase" />
          <Lock size={13} /> Encrypt with a passphrase
        </label>
        {encrypt && <input className="input" type="password" autoComplete="new-password" placeholder="At least 12 characters" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} aria-label="Backup passphrase" style={{ maxWidth: 240 }} />}
      </div>
      {encrypt && <div className="s-help">There is no way to recover an encrypted backup without this passphrase. It is not stored anywhere.</div>}

      <div className="setting-row">
        <div>
          <div className="s-label">Automatic daily backup</div>
          <div className="s-help">Taken while the app is open, kept in the same folder, oldest removed beyond the number below. Automatic backups are not encrypted.</div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={st.auto.enabled} onChange={(e) => void setAuto(e.target.checked)} aria-label="Back up automatically every day" /> Every day
          </label>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            keep
            <input className="input" type="number" min={1} max={60} value={st.auto.keep} style={{ width: 70 }} aria-label="Automatic backups to keep" onChange={(e) => void setAuto(st.auto.enabled, Math.min(60, Math.max(1, Number(e.target.value) || 1)))} />
          </label>
        </div>
      </div>

      {st.backups.length > 0 && (
        <>
          <div className="s-label" style={{ marginTop: 8 }}>
            Recent backups ({st.count})
          </div>
          <ul className="backup-list">
            {st.backups.slice(0, 5).map((b) => (
              <li key={b.name}>
                <a className="link-btn" href={`/api/backup/download/${encodeURIComponent(b.name)}`} download={b.name} aria-label={`Download ${b.name}`}>
                  <Download size={13} /> {relativeTime(b.created_at)}
                </a>
                <span className="faint">
                  {size(b.size)}
                  {b.encrypted ? " · encrypted" : ""}
                  {b.automatic ? " · automatic" : ""}
                </span>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="setting-row" style={{ alignItems: "flex-start", flexDirection: "column", gap: 6 }}>
        <div>
          <div className="s-label">Restore</div>
          <div className="s-help">Restoring replaces what the app is showing, so it is done with the app closed. Stop the app, then run this in a terminal (your current data is moved aside, not deleted; an encrypted backup asks for its passphrase):</div>
        </div>
        <div className="code-line" style={{ width: "100%" }}>
          {st.restore_command}
        </div>
        <div className="s-help">
          Backups are saved in <code>{st.folder}</code> — on this computer only, never in the source code folder. Copy them to another disk or a cloud drive yourself if you want an off-site copy.
        </div>
      </div>
      <div className="ai-note">
        <ShieldCheck /> Nothing leaves this computer unless you copy a backup yourself.
      </div>
    </section>
  );
}
