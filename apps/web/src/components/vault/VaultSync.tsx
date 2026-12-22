import { CloudUpload, Pause, Play, RefreshCw, Unplug } from "lucide-react";
import { type FormEvent, useState } from "react";
import { errorText } from "../../lib/errors";
import { type SyncFound, type SyncState, useVault, vault, VaultLocked } from "../../lib/vault";
import { relativeTime } from "../../lib/util";
import { ConfirmDialog } from "../ConfirmDialog";
import { PlainInput } from "./fields";
import { OwnPassphrase, ReasonHelp, SyncGuide, SyncProblem, SyncWarnings } from "./SyncHelp";
import { PassphraseForm } from "./VaultGate";

const STATE: Record<SyncState["state"], string> = {
  off: "Off",
  paused: "Paused",
  running: "Working…",
  synced: "Up to date",
  pending: "Saved here, sent in a moment",
  waiting: "Waiting",
  problem: "Needs a look",
};

/** "Sync with Git" (B-077) in the vault's settings. */
export function VaultSync({ onPick, onChangePassphrase }: { onPick: (id: string) => void; onChangePassphrase: () => void }) {
  const { status } = useVault();
  const [setup, setSetup] = useState(false);
  const sync = status?.sync;
  if (!sync) return null;
  return (
    <section className="vt-set" aria-labelledby="vt-sync">
      <h3 id="vt-sync">Sync with Git</h3>
      {sync.state === "off" ? (
        <div className="vt-rows">
          <div className="vt-setting">
            <div>
              Off
              <span className="vt-help">Keeps the encrypted file in a private Git repository of yours too, for a second computer. The vault works fully without it.</span>
            </div>
            {!setup && (
              <button type="button" className="btn" onClick={() => setSetup(true)}>
                Set up…
              </button>
            )}
          </div>
          {setup && <Setup onClose={() => setSetup(false)} onChangePassphrase={onChangePassphrase} />}
        </div>
      ) : (
        <SyncOn sync={sync} onPick={onPick} onChangePassphrase={onChangePassphrase} />
      )}
    </section>
  );
}

function Setup({ onClose, onChangePassphrase }: { onClose: () => void; onChangePassphrase: () => void }) {
  const [address, setAddress] = useState(""); // never kept anywhere: git's own settings hold it once the sync is on
  const [found, setFound] = useState<SyncFound | null>(null);
  const [ticked, setTicked] = useState(false);
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState<"" | "test" | "connect">("");
  const [error, setError] = useState<unknown>(null);
  const run = async (what: "test" | "connect") => {
    if (busy || !address.trim()) return;
    setBusy(what);
    setError(null);
    if (what === "test") {
      setFound(null);
      setTicked(false);
      setOwn(false);
    }
    try {
      if (what === "test") setFound(await vault.syncTest(address.trim()));
      else {
        await vault.syncConnect(address.trim(), own);
        onClose();
      }
    } catch (e) {
      if (!(e instanceof VaultLocked)) setError(e);
    } finally {
      setBusy("");
    }
  };
  return (
    <form
      className="vt-form vt-change"
      aria-label="Set up the sync"
      autoComplete="off"
      onSubmit={(e: FormEvent) => {
        e.preventDefault();
        void run("test");
      }}
    >
      <SyncGuide />
      <label className="vt-field">
        Address of the repository
        <PlainInput
          className="vt-mono"
          value={address}
          autoFocus
          readOnly={busy !== ""}
          placeholder="git@example.com:me/vault.git"
          onChange={(e) => {
            setAddress(e.target.value);
            setFound(null);
            setError(null);
          }}
        />
        <span className="vt-help">Git’s own login on this computer is used: your SSH key or a saved token. This app asks for none and stores none.</span>
      </label>
      {error !== null && <SyncProblem error={error} address={address} />}
      {!found && (
        <div className="vt-actions">
          <button className="btn primary" disabled={!address.trim() || busy !== ""}>
            {busy === "test" ? "Testing…" : "Test the connection"}
          </button>
          <button type="button" className="btn ghost" onClick={onClose} disabled={busy !== ""}>
            Cancel
          </button>
          {busy === "test" && <span className="vt-help" role="status">This changes nothing and can take a minute.</span>}
        </div>
      )}
      {found && (
        <>
          <p className="vt-note" role="status">
            <strong>The login works.</strong>{" "}
            {found.found === "empty"
              ? "The repository is empty, as it should be."
              : found.same
                ? "It already holds this vault."
                : "There is a vault in it already. If it is this one from another computer, both are brought together. If it is a different vault, nothing is changed on either side."}{" "}
            Whether it may also write there shows with the first save that is sent.
          </p>
          {found.passphrase === "weak" ? (
            <div className="vt-warn" role="alert">
              <div>
                <strong>Change the passphrase first.</strong> A copy outside this computer can be guessed at for years, so it needs the six generated words or something as strong. Then test the connection
                again.
                <div className="vt-actions">
                  <button
                    type="button"
                    className="btn sm"
                    onClick={() => {
                      setFound(null);
                      onChangePassphrase();
                    }}
                  >
                    Change the passphrase…
                  </button>
                </div>
              </div>
            </div>
          ) : (
            <>
              <SyncWarnings warnings={found.warnings} ticked={ticked} onTick={setTicked} disabled={busy !== ""} />
              {found.passphrase === "own" && <OwnPassphrase warning={found.own_warning ?? ""} ticked={own} onTick={setOwn} disabled={busy !== ""} />}
              <div className="vt-actions">
                <button type="button" className="btn primary" disabled={!ticked || (found.passphrase === "own" && !own) || busy !== ""} onClick={() => void run("connect")}>
                  <CloudUpload /> {busy === "connect" ? "Switching on…" : "Switch the sync on"}
                </button>
                <button type="button" className="btn ghost" onClick={onClose} disabled={busy !== ""}>
                  Cancel
                </button>
              </div>
            </>
          )}
        </>
      )}
    </form>
  );
}

function SyncOn({ sync, onPick, onChangePassphrase }: { sync: SyncState; onPick: (id: string) => void; onChangePassphrase: () => void }) {
  const { entries } = useVault();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [ask, setAsk] = useState(false);
  const run = (work: Promise<void>) => {
    setBusy(true);
    setError("");
    work.catch((e: unknown) => !(e instanceof VaultLocked) && setError(errorText(e))).finally(() => setBusy(false));
  };
  const paused = sync.state === "paused";
  const both = sync.both_changed.map((id) => entries?.find((e) => e.id === id)).filter((e) => e !== undefined);
  return (
    <>
      <div className="vt-rows">
        <div className="vt-setting">
          <div>
            <span role="status">{STATE[sync.state]}</span>
            <span className="vt-help">
              {sync.message ?? (paused ? "Nothing is sent or fetched until you go on." : "Each save is sent a little later by itself.")}
              {sync.last_ok && ` Both places last had the same ${relativeTime(sync.last_ok)}.`}
            </span>
          </div>
          <span className="vt-actions">
            {!paused && (
              <button type="button" className="btn" disabled={busy || sync.state === "running"} onClick={() => run(vault.syncNow())}>
                <RefreshCw /> Sync now
              </button>
            )}
            <button type="button" className="btn" disabled={busy} onClick={() => run(vault.syncPause(!paused))}>
              {paused ? <Play /> : <Pause />} {paused ? "Go on" : "Pause"}
            </button>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setAsk(true)}>
              <Unplug /> Disconnect…
            </button>
          </span>
        </div>
        {(sync.reason === "passphrase" || sync.reason === "costly") && !paused && (
          <div className="vt-change">
            <PassphraseForm label="The passphrase used on the other computer" go="Bring both together" run={(text, anyway) => vault.openTheirs(text, anyway)} />
          </div>
        )}
      </div>
      {error && (
        <p className="vt-error" role="alert">
          {error}
        </p>
      )}
      {!paused && <ReasonHelp reason={sync.reason} kind={sync.kind} />}
      {sync.reason === "weak_passphrase" && (
        <div className="vt-actions">
          <button type="button" className="btn sm" onClick={onChangePassphrase}>
            Change the passphrase…
          </button>
        </div>
      )}
      {sync.public && <p className="vt-warn">Anybody can read this repository without signing in. The vault is encrypted, but set the repository to private on its website.</p>}
      {both.length > 0 && (
        <div className="vt-note">
          <strong>Changed on two computers: both values are kept.</strong> The newer one is shown, the other is a field in the same entry.
          <div className="vt-actions">
            {both.map((e) => (
              <button key={e.id} type="button" className="btn sm" translate="no" onClick={() => onPick(e.id)}>
                {e.title}
              </button>
            ))}
          </div>
        </div>
      )}
      {sync.notice && (
        <p className="vt-warn" role="status">
          <span>{sync.notice}</span>
        </p>
      )}
      {(both.length > 0 || sync.notice) && (
        <div className="vt-actions">
          <button type="button" className="btn sm" disabled={busy} onClick={() => run(vault.syncSeen())}>
            I have looked at it
          </button>
        </div>
      )}
      <ConfirmDialog
        open={ask}
        title="Disconnect the sync?"
        confirmLabel="Disconnect"
        onClose={() => setAsk(false)}
        onConfirm={() => {
          setAsk(false);
          run(vault.syncDisconnect());
        }}
      >
        Nothing is deleted, here or there. The repository keeps every version it has. You can set it up again at any time.
      </ConfirmDialog>
    </>
  );
}
