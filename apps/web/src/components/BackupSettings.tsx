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
    const head = new Uint8Array(await f.slice(0, 7).arrayBuffer());
    return new TextDecoder().decode(head) === "PPOSENC"; // the character after it is the format's version
  } catch {
    return f.name.endsWith(".enc"); // unreadable here: fall back to the name, the server still checks
  }
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });
const KIND_LABEL: Record<string, string> = { manual: "manual", automatic: "automatic", "before-restore": "safety · made before a restore", "before-put-back": "safety · made before a put back" };
const kindOf = (b: BackupFileInfo) => KIND_LABEL[b.kind ?? (b.safety ? "before-restore" : b.automatic ? "automatic" : "manual")] ?? "manual";
const SHOWN = 8;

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
  const [showAll, setShowAll] = useState(false);
  const [showAllSafety, setShowAllSafety] = useState(false);
  const [cleaning, setCleaning] = useState(false);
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
      toast.success(encrypt ? "Encrypted backup saved" : "Backup saved", { description: `Read back and checked. ${r.created}, in your data folder's backups` });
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
  const doCleanSafety = async () => {
    setBusy(true);
    try {
      qc.setQueryData(["backups"], await api.cleanSafetyBackups((st.safety_old ?? []).map((b) => b.name)));
      setCleaning(false);
      toast.success("Old safety backups deleted");
    } catch (e) {
      toast.error((e as Error).message);
      void qc.invalidateQueries({ queryKey: ["backups"] });
    } finally {
      setBusy(false);
    }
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
      toast.success("Restored — reloading", { description: `A safety backup of your previous data is ${r.safety_backup}.${r.previous_data ? ` A copy of the old data folder was kept at ${r.previous_data} — you can delete it in Settings.` : ""}${r.note ? ` ${r.note}` : ""}`, duration: r.note ? 10_000 : undefined });
      setRestoreTarget(null);
      setTimeout(() => window.location.reload(), 1200);
    } catch (e) {
      toast.error((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const backupRow = (b: BackupFileInfo) => {
    const label = `${b.name} — ${kindOf(b)}, ${when(b.created_at)}`;
    return (
      <li key={b.name} data-testid="backup-row">
        <a
          className="link-btn"
          href={`/api/backup/download/${encodeURIComponent(b.name)}`}
          download={b.name}
          aria-label={`Download ${label}`}
          title={b.name}
          onClick={(e) => {
            // a plain link cannot send the pairing header: follow a short-lived signed address instead
            e.preventDefault();
            void openApiFile(`/api/backup/download/${encodeURIComponent(b.name)}`, { download: b.name }).catch((err: Error) => toast.error(err.message));
          }}
        >
          <Download size={13} /> <span>{when(b.created_at)}</span> <span className="faint">({relativeTime(b.created_at)})</span>
        </a>
        <span className={`chip ${b.safety ? "orange" : ""}`}>{kindOf(b)}</span>
        <span className="faint">
          {size(b.size)}
          {b.encrypted ? " · encrypted" : ""}
        </span>
        <button className="btn sm ghost" aria-label={`Restore ${label}`} onClick={() => askRestore({ name: b.name, encrypted: b.encrypted })}>
          <RotateCcw size={13} /> Restore…
        </button>
        <button className="btn sm ghost" aria-label={`Delete ${label}`} onClick={() => setDeleteFile(b)}>
          Delete…
        </button>
      </li>
    );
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
            Last backup: <b>{relativeTime(st.last.created_at)}</b> ({when(st.last.created_at)}, {st.last.automatic ? "automatic" : "manual"}
            {st.last.encrypted ? ", encrypted" : ""}).
          </>
        ) : (
          <b>You haven't backed up yet.</b>
        )}
      </p>
      {st.last_safety && (!st.last || st.last_safety.created_at > st.last.created_at) && (
        <p className="s-help" data-testid="newest-is-safety">
          The newest file below is a safety backup, made {when(st.last_safety.created_at)} before a restore. It holds the data you had <i>then</i>, not what you have now.
        </p>
      )}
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

      <div className="setting-row auto-backup-row">
        <div>
          <div className="s-label">Automatic daily backup</div>
          <div className="s-help">Taken while the app is open, kept in the same folder, oldest automatic ones removed beyond the number below. Backups you made yourself and safety backups made before a restore are never deleted by this: nothing deletes a safety backup unless you choose to (below). Automatic backups, and the safety backup made before every restore, are not encrypted.</div>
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

      {st.backups.some((b) => !b.safety) && (
        <>
          <div className="s-label" style={{ marginTop: 8 }}>
            Backups of your data ({st.count - (st.safety_count ?? 0)})
          </div>
          <ul className="backup-list" aria-label="Backups of your data">
            {st.backups.filter((b) => !b.safety).slice(0, showAll ? undefined : SHOWN).map((b) => backupRow(b))}
          </ul>
          {st.backups.filter((b) => !b.safety).length > SHOWN && (
            <button className="btn sm ghost" onClick={() => setShowAll((v) => !v)}>
              {showAll ? "Show fewer" : `Show all ${st.backups.filter((b) => !b.safety).length}`}
            </button>
          )}
        </>
      )}
      {st.backups.some((b) => b.safety) && (
        <section aria-label="Safety backups" className="backup-safety" data-testid="safety-group">
          <div className="s-label" style={{ marginTop: 10 }}>
            Safety backups — the way back after a restore ({st.safety_count}
            {st.safety_bytes ? `, ${size(st.safety_bytes)}` : ""})
          </div>
          <div className="s-help">Each restore and each put back first saves the data it replaces here. After several restores in a row, your earlier work may be in an older one: check the dates. Nothing deletes these by itself.</div>
          {st.safety_big && (
            <p role="status" className="s-help" data-testid="safety-big">
              Safety backups take up {size(st.safety_bytes ?? 0)} together. Delete the ones you no longer need to free space.
            </p>
          )}
          <ul className="backup-list" aria-label="Safety backups">
            {st.backups.filter((b) => b.safety).slice(0, showAllSafety ? undefined : SHOWN).map((b) => backupRow(b))}
          </ul>
          {st.backups.filter((b) => b.safety).length > SHOWN && (
            <button className="btn sm ghost" onClick={() => setShowAllSafety((v) => !v)}>
              {showAllSafety ? "Show fewer" : `Show all ${st.backups.filter((b) => b.safety).length}`}
            </button>
          )}
          {(st.safety_old?.length ?? 0) > 0 && (
            <div className="s-help" style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
              <span>
                {st.safety_old!.length} safety backup{st.safety_old!.length === 1 ? " is" : "s are"} older than {st.safety_keep_days ?? 30} days.
              </span>
              <button className="btn sm ghost" onClick={() => setCleaning(true)}>
                Review and delete old safety backups…
              </button>
            </div>
          )}
        </section>
      )}
      {(st.foreign_entries?.length ?? 0) > 0 && (
        <p className="s-help" data-testid="foreign-entries">
          Not part of Personal OS and left out of backups: <code>{st.foreign_entries!.join(", ")}</code> (in your data folder).
        </p>
      )}
      {(st.staging_left?.length ?? 0) > 0 && (
        <div className="s-help" role="alert" data-testid="staging-left">
          Left in the scratch folder (<code>PPOS_STAGING_DIR</code>). It may hold your data unencrypted. Personal OS does not
          delete it now; you may delete it yourself when no copy, backup or restore is running.
          <ul>
            {st.staging_left!.map((l) => (
              <li key={l.path}>
                <code>{l.path}</code>: {l.why}.
              </li>
            ))}
          </ul>
        </div>
      )}
      {(st.staging_other?.length ?? 0) > 0 && (
        <p className="s-help" data-testid="staging-other">
          Also in the scratch folder, not made by Personal OS and left alone: <code>{st.staging_other!.join(", ")}</code>
        </p>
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
              {p.own_files.length > 0 && <> It also holds files of yours that are in no backup: <code>{p.own_files.join(", ")}</code>.</>}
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
          Backups are saved in <code>{st.folder}</code> — on this computer only, never in the source code folder. For a copy on another disk, see “Copies in a second place” below.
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
        <p style={{ margin: "0 0 6px" }}>
          This will delete {Math.max(0, st.auto_count - (pruning ?? 0))} older automatic backup{st.auto_count - (pruning ?? 0) === 1 ? "" : "s"}. Backups you made yourself and safety backups made before a restore are not deleted.
        </p>
        <ul className="backup-list" aria-label="Backups that will be deleted">
          {st.backups
            .filter((b) => b.automatic)
            .slice(pruning ?? 0)
            .map((b) => (
              <li key={b.name}>
                {when(b.created_at)} <span className="faint">· {size(b.size)}</span>
              </li>
            ))}
        </ul>
      </ConfirmDialog>
      <ConfirmDialog
        open={cleaning}
        title={`Delete ${st.safety_old?.length ?? 0} old safety backup${st.safety_old?.length === 1 ? "" : "s"}?`}
        confirmLabel="Delete them for good"
        danger
        busy={busy}
        onClose={() => setCleaning(false)}
        onConfirm={doCleanSafety}
      >
        <p style={{ margin: "0 0 6px" }}>
          These are the data your restores replaced, more than {st.safety_keep_days ?? 30} days ago. If your earlier work is only in one of them, deleting it removes that work for good. Check the dates first; the newest {st.safety_keep_newest ?? 3} are kept either way.
        </p>
        <ul className="backup-list" aria-label="Safety backups that will be deleted">
          {(st.safety_old ?? []).map((b) => (
            <li key={b.name}>
              {when(b.created_at)} <span className="faint">· {size(b.size)} · {kindOf(b)}</span>
            </li>
          ))}
        </ul>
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
        {(st.previous_copies?.find((p) => p.name === deleteCopy?.name)?.own_files.length ?? 0) > 0 && (
          <p data-testid="delete-own-files" style={{ margin: "0 0 8px" }}>
            <b>It holds files of yours that are in no backup</b>, for example <code>{st.previous_copies!.find((p) => p.name === deleteCopy!.name)!.own_files.join(", ")}</code>. Move what you want to keep out of the folder first.
          </p>
        )}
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
        <p className="s-help" style={{ margin: "0 0 8px" }}>
          Locked notes and boards then open with the lock password from the time of this backup. The vault is not changed.
        </p>
        {restoreTarget?.encrypted && <input className="input" type="password" autoComplete="off" placeholder="Backup passphrase" aria-label="Passphrase of this backup" value={restorePass} onChange={(e) => setRestorePass(e.target.value)} style={{ width: "100%", marginBottom: 8 }} />}
        <label className="s-help" style={{ display: "grid", gap: 4 }}>
          Type “restore” to confirm
          <input className="input" aria-label="Type restore to confirm" value={restoreWord} onChange={(e) => setRestoreWord(e.target.value)} autoComplete="off" />
        </label>
      </ConfirmDialog>
      <div className="ai-note">
        <ShieldCheck /> Nothing leaves this computer unless you copy a backup yourself or set up copies in a second place.
      </div>
    </section>
  );
}
