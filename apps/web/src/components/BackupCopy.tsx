import { useQuery, useQueryClient } from "@tanstack/react-query";
import { HardDriveUpload, Loader2, TriangleAlert } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../lib/api";
import type { CopyStatus, SyncedFolders } from "../lib/types";
import { relativeTime } from "../lib/util";
import { ConfirmDialog } from "./ConfirmDialog";
import "../styles/work-growth.css";

const MIN = 12; // the shortest passphrase, as for an encrypted backup
const KEEP = [3, 7, 14, 30, 100];
const REMIND = [1, 3, 7, 14, 30];

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
const size = (b: number) => (b >= 1_073_741_824 ? `${(b / 1_073_741_824).toFixed(1)} GB` : b >= 1_048_576 ? `${(b / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(b / 1024))} KB`);
const withCurrent = (list: number[], n: number | null) => (n === null || list.includes(n) ? list : [...list, n].sort((a, b) => a - b));

const useSynced = (enabled = true) => useQuery({ queryKey: ["synced-folders"], queryFn: api.syncedFolders, retry: false, staleTime: 0, enabled });

/** The live data (which it can damage) or backups that are not encrypted lie in a synced folder. The app only says how to move them. */
export function SyncedWarnings() {
  const { data } = useSynced();
  return (
    <>
      {data?.risks.map((r) => (
        <section key={r.title} className="card settings-section backup-section" aria-label={r.title}>
          <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
            <TriangleAlert size={16} /> {r.title}
          </h3>
          <p role="alert" className="wg-error">
            {r.message}
          </p>
          <p>Personal OS never moves anything there by itself. The way out:</p>
          <ol className="synced-steps">
            {r.steps.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>
      ))}
    </>
  );
}

/** The folders OneDrive seems to keep in step on this computer. The person picks; nothing is chosen for them. */
function OneDriveFolders({ chosen, onPick }: { chosen: string; onPick: (folder: string) => void }) {
  const { data, error, isFetching, refetch } = useSynced();
  const found: SyncedFolders["onedrive"] = data?.onedrive ?? [];
  return (
    <fieldset className="onedrive-pick" aria-label="OneDrive folders on this computer">
      {isFetching && !data && <span role="status">Looking for OneDrive folders…</span>}
      {error && <span role="alert">This could not be read: {(error as Error).message}</span>}
      {data && !found.length && (
        <div role="status">
          No OneDrive folder was found. Personal OS does not sign in to OneDrive: a program on this computer has to keep a folder in step (docs/data-and-backups.md has the steps for Linux). If you have one in another place, enter its path under “A folder I choose”.{" "}
          <button type="button" className="btn sm ghost" disabled={isFetching} onClick={() => void refetch()}>
            Look again
          </button>
        </div>
      )}
      {found.map((f) => (
        <label key={f.path}>
          <input type="radio" name="onedrive-folder" checked={chosen === f.suggested} onChange={() => onPick(f.suggested)} />
          <span>
            <b>{f.path}</b> <span className="faint">({f.how})</span>
            {f.note && <span className="wg-error"> {f.note}</span>}
          </span>
        </label>
      ))}
      <div className="s-help">
        The copies get a folder of their own there and are always encrypted. This computer writes the file, OneDrive brings it up; Personal OS has no access to your account and cannot see whether it arrived. If this is your company’s OneDrive, its rules decide what you may keep there: the content cannot be read, the file’s name, size and date can.
      </div>
    </fieldset>
  );
}

/** Folder and passphrase (typed twice): the first set-up, and "change passphrase" later. */
function SetUpForm({ folder: known, onDone, onCancel }: { folder?: string; onDone: (s: CopyStatus) => void; onCancel: () => void }) {
  const [folder, setFolder] = useState(known ?? "");
  const [place, setPlace] = useState<"own" | "onedrive">("own");
  const [words, setWords] = useState("");
  const [again, setAgain] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const short = words.length > 0 && words.length < MIN;
  const differ = again.length > 0 && again !== words;
  const save = async () => {
    setBusy(true);
    setError("");
    try {
      onDone(await api.setUpBackupCopy(folder, words, known === undefined && place === "onedrive"));
      toast.success("Set up. The first copy is being made now.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="copy-form"
      aria-label={known === undefined ? "Set up copies to a second place" : "Choose a new passphrase"}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {known === undefined && (
        <fieldset className="onedrive-pick" aria-label="Where the copies go">
          {(["own", "onedrive"] as const).map((p) => (
            <label key={p}>
              <input type="radio" name="copy-place" checked={place === p} onChange={() => (setPlace(p), setFolder(""), setError(""))} />
              <span>{p === "own" ? "A folder I choose (USB disk, network share, …)" : "A OneDrive folder"}</span>
            </label>
          ))}
        </fieldset>
      )}
      {known === undefined && place === "onedrive" && <OneDriveFolders chosen={folder} onPick={setFolder} />}
      {known === undefined && place === "own" && (
        <label className="wg-field">
          Folder (full path)
          <input className="input" value={folder} onChange={(e) => setFolder(e.target.value)} placeholder="/media/you/USB-DISK/backups" spellCheck={false} autoComplete="off" autoFocus />
        </label>
      )}
      <label className="wg-field">
        {known === undefined ? "Passphrase" : "New passphrase"}
        <input className="input" type="password" value={words} onChange={(e) => setWords(e.target.value)} placeholder={`At least ${MIN} characters, best 5 or more random words`} autoComplete="new-password" autoFocus={known !== undefined} />
      </label>
      <label className="wg-field">
        Repeat passphrase
        <input className="input" type="password" value={again} onChange={(e) => setAgain(e.target.value)} autoComplete="new-password" />
      </label>
      <div className="s-help">
        {known === undefined ? "" : "Copies made so far open only with the old passphrase: keep it as long as you keep them. "}
        <b>Write the passphrase down and keep it away from this computer.</b> It is not stored here, and without it nobody can open the copies.
      </div>
      {(error || short || differ) && (
        <div className="wg-error" role={error ? "alert" : "status"}>
          {error || (short ? `Use at least ${MIN} characters.` : "The two passphrases are not the same.")}
        </div>
      )}
      <div className="backup-actions">
        <button type="submit" className="btn primary" disabled={busy || !folder.trim() || words.length < MIN || words !== again}>
          {busy && <Loader2 className="spin" />} {known === undefined ? "Switch on" : "Change passphrase"}
        </button>
        <button type="button" className="btn ghost" onClick={onCancel}>
          Cancel
        </button>
      </div>
    </form>
  );
}

/** Settings → Backup & Data: automatic encrypted copies on a USB disk, a network share or in a synced folder. */
export function BackupCopy() {
  const qc = useQueryClient();
  const { data: st, error } = useQuery({
    queryKey: ["backup-copy"],
    queryFn: api.backupCopy,
    retry: false,
    refetchInterval: (q) => (q.state.data?.running ? 1500 : q.state.data?.enabled ? 30_000 : false),
  });
  const [form, setForm] = useState<"setup" | "words" | null>(null);
  const [folder, setFolder] = useState<string | null>(null); // what is typed, until it is saved
  const [picking, setPicking] = useState(false); // the list of OneDrive folders is open
  const [picked, setPicked] = useState<string | null>(null); // from that list: made if it is new
  const [lower, setLower] = useState<number | null>(null);
  const [check, setCheck] = useState<string | null>(null); // the passphrase to try, while that field is open
  const [answer, setAnswer] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const show = (s: CopyStatus) => qc.setQueryData(["backup-copy"], s);

  const run = async (work: () => Promise<CopyStatus>) => {
    setBusy(true);
    try {
      show(await work());
      return true;
    } catch (e) {
      toast.error((e as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  };
  const change = (s: CopyStatus, patch: Partial<Pick<CopyStatus, "enabled" | "folder" | "keep" | "remind_days">>, confirm_delete = false, create = false) =>
    run(() => api.changeBackupCopy({ enabled: s.enabled, folder: s.folder, keep: s.keep, remind_days: s.remind_days, ...patch, confirm_delete, create }));

  const head = (
    <h3 style={{ display: "flex", gap: 8, alignItems: "center" }}>
      <HardDriveUpload size={16} /> Copies in a second place
    </h3>
  );
  if (!st)
    return error ? (
      <section className="card settings-section backup-section" aria-label="Copies in a second place">
        {head}
        <p role="alert">This could not be read: {(error as Error).message}</p>
      </section>
    ) : null;

  const done = (s: CopyStatus) => {
    show(s);
    setForm(null);
  };
  const doomed = lower === null ? 0 : Math.max(0, st.copies + 1 - lower);
  return (
    <section className="card settings-section backup-section" aria-label="Copies in a second place">
      {head}
      <p>
        If this computer breaks or is lost, the backups on it are gone too. An encrypted copy on a USB disk, a network share or in a synced folder brings everything back, on any computer.
      </p>

      {(!st.configured || st.damaged) && (
        <>
          {st.damaged && (
            <p role="alert" className="wg-error">
              {st.problem}
            </p>
          )}
          {form === "setup" ? (
            <SetUpForm onDone={done} onCancel={() => setForm(null)} />
          ) : (
            <div className="backup-actions">
              <button className="btn" onClick={() => setForm("setup")}>
                Set up…
              </button>
              {!st.damaged && <span className="faint">Off. One copy a day, made by itself while the app is open.</span>}
            </div>
          )}
        </>
      )}

      {st.configured && !st.damaged && (
        <>
          <p data-testid="copy-last" className="copy-last">
            {st.last ? (
              <>
                Last good copy: <b>{relativeTime(st.last.at)}</b> ({when(st.last.at)}, {size(st.last.size)}). It was read back and compared after writing{st.service ? ", on this computer" : ""}.
              </>
            ) : (
              <b>{st.copies > 0 ? "There is no copy with the new passphrase yet. The older ones open with the old one." : "There is no copy in this folder yet."}</b>
            )}{" "}
            {st.copies > 0 && (
              <span className="faint">
                {st.copies} {st.copies === 1 ? "copy takes" : "copies take"} up {size(st.used)}
                {st.free === null ? "" : `; ${size(st.free)} free`}.
              </span>
            )}
          </p>
          {st.problem && (
            <p role="alert" className="wg-error" data-testid="copy-problem">
              {st.problem}
            </p>
          )}
          {st.warning && (
            <p role="status" className="s-help">
              {st.warning}
            </p>
          )}
          {st.service && (
            <p className="s-help" data-testid="copy-service">
              This folder {st.service_sure ? "seems to be" : "may be"} kept in step by {st.service}{st.service_sure ? "" : " (only its name looks like it)"}. This computer writes the file, {st.service} brings it up: Personal OS cannot see whether it arrived, or whether {st.service} is paused or full. To check, open {st.service} in the browser now and then and look for{" "}
              {st.last ? (
                <>
                  <b>{st.last.name}</b> ({size(st.last.size)})
                </>
              ) : (
                "the newest file"
              )}
              . Its content is encrypted; its name, size and date can be seen there. A company’s rules decide what you may keep in its {st.service}.
            </p>
          )}
          {st.same_disk && !st.service && <p className="s-help">This folder is on the same disk as your data. That helps only if the folder is synced to another place.</p>}
          <div className="backup-actions">
            <button className="btn" disabled={busy || st.running || !st.enabled} onClick={() => void run(api.runBackupCopy)}>
              {st.running ? <Loader2 className="spin" /> : <HardDriveUpload />} {st.running ? "Copying…" : "Copy now"}
            </button>
          </div>

          <div className="setting-row">
            <div>
              <div className="s-label">Copy every day</div>
              <div className="s-help">While the app is open. If the disk is not connected, the copy is made when it is.</div>
            </div>
            <input type="checkbox" checked={st.enabled} disabled={busy} onChange={(e) => void change(st, { enabled: e.target.checked })} aria-label="Copy to the second place every day" />
          </div>
          <form
            className="setting-row"
            onSubmit={(e) => {
              e.preventDefault();
              if (folder !== null) void change(st, { folder }, false, folder === picked).then((ok) => ok && (setFolder(null), setPicking(false)));
            }}
          >
            <label className="wg-field copy-folder">
              Folder
              <input className="input" value={folder ?? st.folder} onChange={(e) => setFolder(e.target.value)} spellCheck={false} autoComplete="off" />
            </label>
            {!picking && (
              <button type="button" className="btn sm ghost" onClick={() => setPicking(true)}>
                Find OneDrive…
              </button>
            )}
            {folder !== null && folder !== st.folder && (
              <span className="backup-actions">
                <button type="submit" className="btn sm primary" disabled={busy || !folder.trim()}>
                  Use this folder
                </button>
                <button type="button" className="btn sm ghost" onClick={() => (setFolder(null), setPicking(false))}>
                  Cancel
                </button>
              </span>
            )}
          </form>
          {picking && <OneDriveFolders chosen={folder ?? st.folder} onPick={(f) => (setFolder(f), setPicked(f))} />}
          <div className="setting-row">
            <div>
              <div className="s-label">Keep</div>
              <div className="s-help">With a limit, the oldest copies made on this computer are deleted after a newer one was checked. Other files in the folder are never touched.{st.service ? ` Here at least ${st.keep_min} stay, and an old one goes only with a later copy, as the newest may not have left this computer yet: so there can be one more than the limit. What is deleted here, ${st.service} deletes on its side too; its recycle bin may keep it for a while.` : ""}{st.keep_note && <b data-testid="copy-keep-note"> {st.keep_note}</b>}</div>
            </div>
            <select
              className="input copy-select"
              value={st.keep ?? "all"}
              disabled={busy}
              aria-label="How many copies to keep"
              onChange={(e) => {
                const n = e.target.value === "all" ? null : Number(e.target.value);
                if (n !== null && (st.keep === null || n < st.keep) && st.copies + 1 > n) setLower(n);
                else void change(st, { keep: n });
              }}
            >
              <option value="all">Every copy</option>
              {withCurrent(KEEP.filter((n) => n >= st.keep_min), st.keep).map((n) => (
                <option key={n} value={n}>
                  The newest {n}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <div>
              <div className="s-label">Remind me</div>
              <div className="s-help">A note at the top of the app when the last good copy is older than this.</div>
            </div>
            <select className="input copy-select" value={st.remind_days} disabled={busy} aria-label="Remind me when the last copy is older than" onChange={(e) => void change(st, { remind_days: Number(e.target.value) })}>
              {withCurrent(REMIND, st.remind_days).map((n) => (
                <option key={n} value={n}>
                  After {n} day{n === 1 ? "" : "s"}
                </option>
              ))}
            </select>
          </div>
          <div className="setting-row">
            <div>
              <div className="s-label">Passphrase</div>
              <div className="s-help">Not stored on this computer. To restore: “Restore from a file…” above, with the newest copy and this passphrase. It works on a new computer too.</div>
            </div>
            {form !== "words" && check === null && (
              <span className="backup-actions">
                <button className="btn sm ghost" onClick={() => (setCheck(""), setAnswer(null))}>
                  Do I still know it?
                </button>
                <button className="btn sm ghost" onClick={() => setForm("words")}>
                  Change…
                </button>
              </span>
            )}
          </div>
          {form === "words" && <SetUpForm folder={st.folder} onDone={done} onCancel={() => setForm(null)} />}
          {check !== null && (
            <form
              className="backup-actions"
              aria-label="Check the passphrase"
              onSubmit={(e) => {
                e.preventDefault();
                setBusy(true);
                api
                  .checkCopyPassphrase(check)
                  .then((r) => setAnswer(r.opens))
                  .catch((err: Error) => toast.error(err.message))
                  .finally(() => setBusy(false));
              }}
            >
              <input className="input copy-select" type="password" autoComplete="off" value={check} onChange={(e) => (setCheck(e.target.value), setAnswer(null))} aria-label="Passphrase to check" autoFocus />
              <button type="submit" className="btn sm" disabled={busy || !check}>
                Check
              </button>
              <button type="button" className="btn sm ghost" onClick={() => setCheck(null)}>
                Close
              </button>
              {answer !== null && (
                <span role="status" className={answer ? "" : "wg-error"}>
                  {answer ? "Yes, this opens your copies." : "No, this does not open the copies. If it is lost, choose a new one now, for the copies made from then on. Those made so far then stay closed for ever."}
                </span>
              )}
            </form>
          )}
        </>
      )}
      <ConfirmDialog
        open={lower !== null}
        title={`Keep only the newest ${lower ?? ""}?`}
        confirmLabel={`Keep ${lower ?? ""}`}
        danger
        busy={busy}
        onClose={() => setLower(null)}
        onConfirm={async () => {
          await change(st, { keep: lower }, true);
          setLower(null);
        }}
      >
        <p style={{ margin: 0 }}>
          {st.service ? "With the next copies" : "After the next good copy"}, the {doomed === 1 ? "oldest copy" : `${doomed} oldest copies`} in the folder will be deleted for good, and later one for each new copy.
        </p>
      </ConfirmDialog>
    </section>
  );
}
