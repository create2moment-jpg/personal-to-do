import { DownloadCloud } from "lucide-react";
import { useState } from "react";
import { vault, VaultError } from "../../lib/vault";
import { SYNC_WARNINGS } from "../../lib/vaultSync";
import { PlainInput } from "./fields";
import { SyncProblem, SyncWarnings } from "./SyncHelp";
import { Gate, PassphraseForm } from "./VaultGate";

/** A computer without a vault: take over the one that another computer keeps in the repository. */
export function StartFrom({ onBack }: { onBack: () => void }) {
  const [address, setAddress] = useState("");
  const [ticked, setTicked] = useState(false);
  const [error, setError] = useState<unknown>(null);
  return (
    <Gate wide icon={<DownloadCloud />} title="Take over your vault" lead="From the private repository your other computer sends it to. The repository stays as it is.">
      <div className="vt-form">
        <label className="vt-field">
          Address of the repository
          <PlainInput
            className="vt-mono"
            value={address}
            autoFocus
            placeholder="git@example.com:me/vault.git"
            onChange={(e) => {
              setAddress(e.target.value);
              setError(null);
            }}
          />
          <span className="vt-help">Git’s own login on this computer is used: your SSH key or a saved token.</span>
        </label>
        {error !== null && <SyncProblem error={error} address={address} />}
        <SyncWarnings warnings={SYNC_WARNINGS} ticked={ticked} onTick={setTicked} disabled={false} />
      </div>
      <PassphraseForm
        label="The passphrase of that vault"
        go="Take it over"
        blocked={!address.trim() || !ticked}
        run={async (text, anyway) => {
          setError(null);
          try {
            await vault.startFrom(address.trim(), text, anyway);
          } catch (e) {
            if (e instanceof VaultError && (e.code === "VaultSyncError" || e.code === "VaultSyncAddressError")) {
              setError(e);
              return;
            }
            throw e;
          }
        }}
      />
      <button type="button" className="btn ghost" onClick={onBack}>
        Make a new vault instead
      </button>
    </Gate>
  );
}
