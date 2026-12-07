import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, Download, FileUp, Loader2, Lock, RotateCcw, ShieldCheck } from "lucide-react";
import { useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import { openApiFile } from "../lib/bind";
import type { BackupFileInfo } from "../lib/types";
import { relativeTime } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";
import "../styles/work-growth.css";

const MAX_KEEP = 365;
type RestoreTarget = { name: string; encrypted: boolean; file?: File };

/** An encrypted backup starts with this marker, whatever the file is called. */
async function isEncryptedFile(f: File): Promise<boolean> {
  try {
    const head = new Uint8Array(await f.slice(0, 8).arrayBuffer());
    return new TextDecoder().decode(head) === "PPOSENC1";
  } catch {
    return f.name.endsWith(".enc"); // unreadable here: fall back to the name, the server still checks
  }
}

const size = (b: number) => (b > 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);

/** Settings → Backup & restore: back up now (optionally encrypted), daily automatic backups, how to restore. */
export function BackupSettings() {
  const qc = useQueryClient();
  const { data: st, error, refetch, isFetching } = useQuery({ queryKey: ["backups"], queryFn: api.backups, retry: false });
  const [deleteCopy, setDeleteCopy] = useState<{ name: string; path: string; checked: string | null | undefined } | null>(null);
  const [deleteFile, setDeleteFile] = useState<BackupFileInfo | null>(null);
  const [deleteWord, setDeleteWord] = useState("");
  const [passphrase, setPassphrase] = useState("");
  const [putBack, setPutBack] = useState<string | null>(null);
  const [encrypt, setEncrypt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [keepText, setKeepText] = useState<string | null>(null); // what is typed, until you press Enter or leave the field
  const [pruning, setPruning] = useState<number | null>(null);
  const [restoreTarget, setRestoreTarget] = useState<RestoreTarget | null>(null);
  const [restorePass, setRestorePass] = useState("");
  const [restoreWord, setRestoreWord] = useState("");
  const fileInput = useRef<HTMLInputElement>(null);
  if (!st) {
    // never vanish: when the backup list cannot be read, say so (and why) and offer to try again
    if (!error) return null;
    return (
      <section className="card settings-section backup-section" aria-label="Backup and restore">
        <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <Archive size={16} /> Backup & restore
        </h3>
        <p role="alert" data-testid="backup-error">
          Backups could not be read: {(error as Error).message}
        </p>
        <button className="btn" disabled={isFetching} onClick={() => void refetch()}>
          Try again
        </button>
      </section>
    );
  }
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
  const setAuto = async (enabled: boolean, keep = st.auto.keep, confirmPrune = false) => {
    try {
      qc.setQueryData(["backups"], await api.setAutoBackup(enabled, keep, confirmPrune));
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    }
  };
  /** Save the "keep" number: only on Enter or leaving the field, validated, and never silently deleting. */
  const commitKeep = async () => {
    if (keepText === null) return;
    const n = Number(keepText);
    setKeepText(null);
    if (keepText.trim() === "" || !Number.isInteger(n) || n < 1 || n > MAX_KEEP) {
      toast.error(`Keep a whole number from 1 to ${MAX_KEEP}`);
      return;
    }
    if (n === st.auto.keep) return;
    const doomed = st.auto.enabled ? Math.max(0, st.auto_count - n) : 0; // only automatic backups: safety backups are never pruned by this number
    if (doomed > 0) setPruning(n);
    else await setAuto(st.auto.enabled, n);
  };
  const askRestore = (t: RestoreTarget) => {
    setRestorePass("");
    setRestoreWord("");
    setRestoreTarget(t);
  };
  const askDeleteCopy = (name: string, path: string) => {
    setDeleteWord("");
    setDeleteCopy({ name, path, checked: undefined }); // undefined: still checking the backup
    api
      .checkPreviousCopy(name)
      .then((r) => setDeleteCopy((d) => (d && d.name === name ? { ...d, checked: r.checked_backup } : d)))
      .catch(() => setDeleteCopy((d) => (d && d.name === name ? { ...d, checked: null } : d)));
  };
  const doDeleteCopy = async () => {
    if (!deleteCopy) return;
    setBusy(true);
    try {
      qc.setQueryData(["backups"], await api.deletePreviousCopy(deleteCopy.name));
      setDeleteCopy(null);
      toast.success("Deleted the previous data");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doDeleteFile = async () => {
    if (!deleteFile) return;
    setBusy(true);
    try {
      qc.setQueryData(["backups"], await api.deleteBackup(deleteFile.name));
      setDeleteFile(null);
      toast.success("Backup deleted");
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doPutBack = async () => {
    if (!putBack) return;
    setBusy(true);
    try {
      const r = await api.putBackPreviousCopy(putBack);
      toast.success("Put back — reloading", { description: `A safety backup of the data you had is ${r.safety_backup}.` });
      setPutBack(null);
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const doRestore = async () => {
    if (!restoreTarget) return;
    setBusy(true);
    try {
      const r = restoreTarget.file ? await api.restoreUpload(restoreTarget.file, restorePass) : await api.restoreBackup(restoreTarget.name, restorePass);
      toast.success("Restored — reloading", { description: `A safety backup of your previous data is ${r.safety_backup}.${r.previous_data ? ` A copy of the old data folder was kept at ${r.previous_data} — you can delete it in Settings.` : ""}` });
      setRestoreTarget(null);
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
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
      {st.auto_error && (
        <p role="alert" className="backup-problem" data-testid="auto-backup-error" style={{ color: "var(--danger, #b42318)" }}>
          {st.auto_error.message}
        </p>
      )}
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
          <div className="s-help">Taken while the app is open, kept in the same folder, oldest removed beyond the number below. Safety backups made before a restore are not counted: they are the way back and are kept for at least 30 days (delete them yourself below). Automatic backups, and the safety backup made before every restore, are not encrypted.</div>
        </div>
        <div style={{ display: "flex", gap: 8, alignItems: "center" }}>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            <input type="checkbox" checked={st.auto.enabled} onChange={(e) => void setAuto(e.target.checked)} aria-label="Back up automatically every day" /> Every day
          </label>
          <label style={{ display: "inline-flex", gap: 6, alignItems: "center" }}>
            keep
            <input
              className="input"
              type="number"
              min={1}
              max={MAX_KEEP}
              value={keepText ?? st.auto.keep}
              style={{ width: 80 }}
              aria-label="Automatic backups to keep"
              onChange={(e) => setKeepText(e.target.value)}
              onBlur={() => void commitKeep()}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault(); // the confirm dialog may take focus: the Enter must not then "click" its Cancel button
                  void commitKeep();
                }
                if (e.key === "Escape") setKeepText(null);
              }}
            />
          </label>
        </div>
      </div>

      {st.backups.length > 0 && (
        <>
          <div className="s-label" style={{ marginTop: 8 }}>
            Recent backups ({st.count})
          </div>
          <ul className="backup-list">
            {st.backups.slice(0, 8).map((b) => (
              <li key={b.name}>
                <a
                  className="link-btn"
                  href={`/api/backup/download/${encodeURIComponent(b.name)}`}
                  download={b.name}
                  aria-label={`Download ${b.name}`}
                  onClick={(e) => {
                    // a plain link cannot send the pairing header: follow a short-lived signed address instead
                    e.preventDefault();
                    void openApiFile(`/api/backup/download/${encodeURIComponent(b.name)}`, { download: b.name }).catch((err: Error) => toast.error(err.message));
                  }}
                >
                  <Download size={13} /> {relativeTime(b.created_at)}
                </a>
                <span className="faint">
                  {size(b.size)}
                  {b.encrypted ? " · encrypted" : ""}
                  {b.automatic ? " · automatic" : ""}
                  {b.safety ? " · safety (made before a restore)" : ""}
                </span>
                <button className="btn sm ghost" aria-label={`Restore ${b.name}`} onClick={() => askRestore({ name: b.name, encrypted: b.encrypted })}>
                  <RotateCcw size={13} /> Restore…
                </button>
                <button className="btn sm ghost" aria-label={`Delete ${b.name}`} onClick={() => setDeleteFile(b)}>
                  Delete…
                </button>
              </li>
            ))}
          </ul>
        </>
      )}

      <div className="setting-row" style={{ alignItems: "flex-start", flexDirection: "column", gap: 6 }}>
        <div>
          <div className="s-label">Restore</div>
          <div className="s-help">Pick one of the backups above, or a backup file from your computer. A fresh backup of your current data is made first, so you can undo a restore. An encrypted backup asks for its passphrase.</div>
        </div>
        <div className="backup-actions">
          <button className="btn" onClick={() => fileInput.current?.click()}>
            <FileUp /> Restore from a file…
          </button>
          <input
            ref={fileInput}
            type="file"
            accept=".gz,.enc,.tar.gz"
            hidden
            aria-label="Backup file to restore"
            onChange={(e) => {
              const f = e.target.files?.[0];
              e.target.value = "";
              if (f) void isEncryptedFile(f).then((encrypted) => askRestore({ name: f.name, encrypted, file: f }));
            }}
          />
        </div>
        {st.restore_notice && (
          <div className="s-help" role="status" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>{st.restore_notice.message}</span>
            <button className="btn sm ghost" onClick={() => void api.dismissRestoreNotice().then((r) => qc.setQueryData(["backups"], r))}>
              Dismiss
            </button>
          </div>
        )}
        {st.previous_copies?.map((p) => (
          <div key={p.name} className="s-help" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
            <span>
              Data from before a restore (a plaintext copy, not encrypted) is still at <code>{p.path}</code> ({size(p.size)}). It may hold your real data — use <b>Put back</b> to make it your current data again.
            </span>
            <button className="btn sm" aria-label={`Put back ${p.name}`} onClick={() => setPutBack(p.name)}>
              Put back
            </button>
            <button
              className="btn sm ghost"
              aria-label={`Delete ${p.name}`}
              onClick={() => askDeleteCopy(p.name, p.path)}
            >
              Delete
            </button>
          </div>
        ))}
        <details className="s-help">
          <summary>Or restore from a terminal, with the app closed</summary>
          <div className="code-line" style={{ width: "100%" }}>
            {st.restore_command}
          </div>
        </details>
        <div className="s-help">
          Backups are saved in <code>{st.folder}</code> — on this computer only, never in the source code folder. Copy them to another disk or a cloud drive yourself if you want an off-site copy.
        </div>
      </div>
      <ConfirmDialog
        open={pruning !== null}
        title={`Keep only ${pruning} automatic backup${pruning === 1 ? "" : "s"}?`}
        confirmLabel={`Delete ${Math.max(0, st.auto_count - (pruning ?? 0))} older`}
        danger
        onClose={() => setPruning(null)}
        onConfirm={async () => {
          const n = pruning;
          setPruning(null);
          if (n !== null) await setAuto(st.auto.enabled, n, true);
        }}
      >
        <p style={{ margin: 0 }}>
          This will delete {Math.max(0, st.auto_count - (pruning ?? 0))} older automatic backup{st.auto_count - (pruning ?? 0) === 1 ? "" : "s"}. Backups you made yourself are never deleted.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={deleteCopy !== null}
        title="Delete this previous data?"
        confirmLabel="Delete it for good"
        danger
        busy={busy}
        confirmDisabled={deleteCopy?.checked === undefined || (deleteCopy?.checked === null && deleteWord.trim().toLowerCase() !== "delete")}
        onClose={() => setDeleteCopy(null)}
        onConfirm={doDeleteCopy}
      >
        <p style={{ margin: "0 0 8px" }}>
          This permanently deletes <code>{deleteCopy?.path}</code>. It cannot be undone.
        </p>
        {deleteCopy?.checked === undefined && <p className="s-help">Checking whether a backup of this data exists…</p>}
        {typeof deleteCopy?.checked === "string" && (
          <p data-testid="delete-checked" style={{ margin: 0 }}>
            A backup of this data exists and was checked just now: <b>{deleteCopy.checked}</b>. You can restore it from the list above.
          </p>
        )}
        {deleteCopy?.checked === null && (
          <>
            <p data-testid="delete-unchecked" style={{ margin: "0 0 8px" }}>
              <b>No checked backup of this data was found.</b> This folder may be the only copy of it. Use <b>Put back</b> instead, or be sure you do not need it.
            </p>
            <label className="s-help" style={{ display: "grid", gap: 4 }}>
              Type “delete” to confirm
              <input className="input" aria-label="Type delete to confirm" value={deleteWord} onChange={(e) => setDeleteWord(e.target.value)} autoComplete="off" />
            </label>
          </>
        )}
      </ConfirmDialog>
      <ConfirmDialog
        open={deleteFile !== null}
        title="Delete this backup?"
        confirmLabel="Delete backup"
        danger
        busy={busy}
        onClose={() => setDeleteFile(null)}
        onConfirm={doDeleteFile}
      >
        <p style={{ margin: 0 }}>
          “{deleteFile?.name}” ({deleteFile ? size(deleteFile.size) : ""}) will be deleted for good.
          {deleteFile?.safety ? " It is the safety backup made before a restore — the way back to what you had then." : ""}
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={putBack !== null}
        title="Put this data back?"
        confirmLabel="Put back and replace current data"
        danger
        busy={busy}
        onClose={() => setPutBack(null)}
        onConfirm={doPutBack}
      >
        <p style={{ margin: 0 }}>
          This makes the saved folder your current data again. What you have now is backed up first, and the app reloads when it is done.
        </p>
      </ConfirmDialog>
      <ConfirmDialog
        open={restoreTarget !== null}
        title="Restore this backup?"
        confirmLabel="Replace all my data"
        danger
        busy={busy}
        confirmDisabled={restoreWord.trim().toLowerCase() !== "restore" || (restoreTarget?.encrypted && restorePass.length === 0) || false}
        onClose={() => setRestoreTarget(null)}
        onConfirm={doRestore}
      >
        <p style={{ margin: "0 0 8px" }}>
          <b>This replaces all current data</b> with “{restoreTarget?.name}”. A safety backup of what you have now is made first, and the app reloads when it is done.
        </p>
        {restoreTarget?.encrypted && <input className="input" type="password" autoComplete="off" placeholder="Backup passphrase" aria-label="Passphrase of this backup" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} style={{ width: "100%", marginBottom: 8 }} />}
        <label className="s-help" style={{ display: "grid", gap: 4 }}>
          Type “restore” to confirm
          <input className="input" aria-label="Type restore to confirm" value={restoreWord} onChange={(e) => setRestoreWord(e.target.value)} autoComplete="off" />
        </label>
      </ConfirmDialog>
      <div className="ai-note">
        <ShieldCheck /> Nothing leaves this computer unless you copy a backup yourself.
      </div>
    </section>
  );
}
