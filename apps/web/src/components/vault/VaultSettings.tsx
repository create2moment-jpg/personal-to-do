import { ArchiveRestore, Printer } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { toast } from "sonner";
import { errorText } from "../../lib/errors";
import { useVault, vault, VaultError, VaultLocked, type VaultVersion, type VersionList } from "../../lib/vault";
import { Dialog } from "../primitives";
import { SecretInput } from "./fields";
import { CheckSheet, RecoverySheet } from "./RecoverySheet";
import { failed } from "./VaultEntry";
import { ChoosePassphrase, fileSize, PassphraseForm, PassphraseNow, versionDate } from "./VaultGate";
import { useSecond } from "./VaultClip";
import { VaultSync } from "./VaultSync";
import { OwnPassphrase } from "./SyncHelp";
import { WayBack } from "./VaultRecovery";

export function VaultSettings({ onPick, wayBack = false }: { onPick: (id: string) => void; wayBack?: boolean }) {
  const { status, changed } = useVault();
  const [changing, setChanging] = useState(false);
  const [sheet, setSheet] = useState(false);
  const [check, setCheck] = useState(false);
  const [saves, setSaves] = useState(0);
  const changeNow = () => {
    setChanging(true);
    window.setTimeout(() => document.getElementById("vt-s-pass")?.scrollIntoView({ block: "start" }), 0);
  };
  return (
    <section className="vt-entry vt-settings" aria-label="Vault settings">
      <h2 className="vt-entry-title">Vault settings</h2>
      {changed && <PassphraseNow />}

      <section className="vt-set" aria-labelledby="vt-s-lock">
        <h3 id="vt-s-lock">Lock</h3>
        <div className="vt-rows">
          <label className="vt-setting">
            <span>
              Lock by itself after
              <span className="vt-help">Without use. Putting the computer to sleep locks it at once.</span>
            </span>
            <select className="select" value={status?.idle_minutes ?? 5} onChange={(e) => void vault.setIdle(Number(e.target.value)).then(() => { toast("Saved"); setSaves((n) => n + 1); }).catch(failed)}>
              {status?.idle_choices.map((m) => (
                <option key={m} value={m}>
                  {m === 1 ? "1 minute" : `${m} minutes`}
                </option>
              ))}
            </select>
          </label>
        </div>
      </section>

      <section className="vt-set" aria-labelledby="vt-s-pass">
        <h3 id="vt-s-pass">Passphrase</h3>
        <div className="vt-rows">
          <div className="vt-setting">
            <span>
              Change the passphrase
              <span className="vt-help">Older versions and backups still open with the old one.</span>
            </span>
            {!changing && (
              <button type="button" className="btn" onClick={() => setChanging(true)}>
                Change…
              </button>
            )}
          </div>
          {changing && <ChangePassphrase onClose={(done) => { setChanging(false); if (done) setSaves((n) => n + 1); }} />}
          <div className="vt-setting">
            <span>
              Recovery sheet
              <span className="vt-help">One page: where the file is, how to open it without this app, and a line for the passphrase.</span>
            </span>
            <span className="vt-actions">
              <button type="button" className="btn" onClick={() => setCheck(true)}>
                Check my sheet
              </button>
              <button type="button" className="btn" onClick={() => setSheet(true)}>
                <Printer /> Print…
              </button>
            </span>
          </div>
        </div>
      </section>

      <WayBack start={wayBack} onChangePassphrase={changeNow} onSaved={() => setSaves((n) => n + 1)} />
      <Versions saves={saves} />
      <VaultSync onPick={onPick} onChangePassphrase={changeNow} />
      <RecoverySheet open={sheet} onClose={() => setSheet(false)} />
      <CheckSheet open={check} onClose={() => setCheck(false)} Input={SecretInput} />
    </section>
  );
}

function ChangePassphrase({ onClose }: { onClose: (done: boolean) => void }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [warning, setWarning] = useState(""); // the sync is on and the new one is made up: asked separately
  const [own, setOwn] = useState(false);
  const now = useSecond(until > 0);
  const wait = Math.max(0, Math.ceil((until - now) / 1000));
  const words = useCallback(() => vault.generate({ kind: "words", words: 6, separator: "-", length: 20, groups: ["lower"], avoid_look_alikes: false }), []);
  const choose = useCallback((p: string) => {
    setNext(p);
    setWarning(""); // another passphrase, another question
    setOwn(false);
  }, []);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!current || !next || busy || wait > 0 || (warning && !own)) return;
    setBusy(true);
    setError("");
    try {
      await vault.changePassphrase(current, next, own);
      onClose(true);
    } catch (err) {
      setBusy(false);
      if (err instanceof VaultLocked) return;
      if (err instanceof VaultError && err.code === "TooManyAttemptsError") setUntil(Date.now() + err.retryAfter * 1000);
      else if (err instanceof VaultError && err.code === "OwnPassphraseError") setWarning(err.message);
      else if (err instanceof VaultError && err.status === 0) setError("No answer came, so it is not certain which passphrase is valid. Lock the vault and try the new one first; if it does not open, the old one is still valid.");
      else setError(`${errorText(err)} The old passphrase is still the valid one.`);
    }
  };
  return (
    <form className="vt-form vt-change" onSubmit={(e) => void submit(e)} aria-label="Change the passphrase" autoComplete="off">
      <label className="vt-field">
        The passphrase of now
        <SecretInput what="current passphrase" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus readOnly={busy} />
      </label>
      <ChoosePassphrase label="The new passphrase" busy={busy} onChoose={choose} suggest={words} />
      {warning && <OwnPassphrase warning={warning} ticked={own} onTick={setOwn} disabled={busy} />}
      {error && (
        <p className="vt-error" role="alert">
          {error}
        </p>
      )}
      {wait > 0 && (
        <p className="vt-error" role="alert">
          Too many wrong tries. You can try again in {wait} s.
        </p>
      )}
      <div className="vt-foot">
        <button className="btn primary" disabled={!current || !next || busy || wait > 0 || (warning !== "" && !own)}>
          {busy ? "Changing…" : wait > 0 ? `Wait ${wait} s` : "Change the passphrase"}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={() => onClose(false)}>
          Cancel
        </button>
      </div>
      <p className="vt-help">Write the new one on your recovery sheet before you go on.</p>
    </form>
  );
}

function Versions({ saves }: { saves: number }) {
  const [list, setList] = useState<VersionList | null>(null);
  const [error, setError] = useState("");
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState<VaultVersion | null>(null);
  const load = useCallback(() => {
    setError("");
    vault.versions().then(setList, (e: unknown) => !(e instanceof VaultLocked) && setError(errorText(e)));
  }, []);
  useEffect(load, [load, saves]); // again after a save from here, never because of a status: that would count as use
  const rows = [...(list?.versions ?? [])].sort((a, b) => b.number - a.number);
  return (
    <section className="vt-set" aria-labelledby="vt-s-versions">
      <h3 id="vt-s-versions">Versions</h3>
      <p className="vt-help">
        Every save keeps the file from before. {list ? `${rows.length} ${rows.length === 1 ? "version" : "versions"}, ${fileSize(list.total_size)} in all.` : ""} None is removed by itself.
      </p>
      {error && (
        <p className="vt-warn" role="alert">
          <span>{error}</span>
          <button type="button" className="btn sm" onClick={load}>
            Try again
          </button>
        </p>
      )}
      {!list && !error && (
        <p className="faint" role="status">
          Loading…
        </p>
      )}
      {rows.length > 0 && (
        <ul className="vt-rows vt-deleted">
          {(all ? rows : rows.slice(0, 6)).map((v) => (
            <li key={v.name}>
              <span className="vt-item-text">
                <span>
                  {versionDate(v)} {v.current && <span className="chip accent">Now</span>}
                </span>
                <span className="vt-item-sub">
                  {fileSize(v.size)}
                  {!v.readable ? " · cannot be read" : !v.intact ? " · changed since it was saved" : !v.saved_here ? " · from a backup or another computer" : ""}
                </span>
              </span>
              {!v.current && (
                <button type="button" className="btn sm" disabled={!v.readable} onClick={() => setOpen(v)}>
                  <ArchiveRestore /> Go back to this
                </button>
              )}
            </li>
          ))}
        </ul>
      )}
      {rows.length > 6 && (
        <button type="button" className="btn sm ghost vt-add-field" onClick={() => setAll(!all)}>
          {all ? "Show fewer" : `Show all ${rows.length}`}
        </button>
      )}
      <Dialog open={open !== null} onClose={() => setOpen(null)} label="Go back to a version" width={480}>
        {open && (
          <div className="wg-dialog">
            <h3>Go back to {versionDate(open)}</h3>
            <p className="muted">This version becomes the vault, for every window. The vault as it is now stays in this list, so you can come back.</p>
            <PassphraseForm version={open.name} label="The passphrase this version was saved with" onOpen={() => { setOpen(null); load(); }} />
          </div>
        )}
      </Dialog>
    </section>
  );
}
