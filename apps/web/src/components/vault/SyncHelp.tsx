import { TriangleAlert } from "lucide-react";
import { errorText } from "../../lib/errors";
import { VaultError } from "../../lib/vault";
import { type HelpStep, loginHelp, type Place, placeOf } from "../../lib/vaultSync";

/** How to make the repository, as short as it can be. */
export function SyncGuide() {
  return (
    <details className="vt-details">
      <summary>How to make an empty private repository</summary>
      <ol className="vt-steps">
        <li>
          On your Git site choose <strong>New repository</strong> and give it any name, such as “vault”.
        </li>
        <li>
          Set it to <strong>Private</strong>. Add nothing to it: no README, no licence, no .gitignore.
        </li>
        <li>
          Create it and copy its <strong>SSH</strong> address, like <code>git@example.com:me/vault.git</code>.
        </li>
      </ol>
      <p>
        No Git site? A folder on another disk works too. Make it with <code>git init --bare /full/path/vault.git</code> and enter that path.
      </p>
    </details>
  );
}

export function Steps({ steps }: { steps: HelpStep[] }) {
  return (
    <ol className="vt-steps">
      {steps.map((s) => (
        <li key={s.text}>
          {s.text}
          {s.command && <code className="vt-command">{s.command}</code>}
        </li>
      ))}
    </ol>
  );
}

/** Why the other place could not be used, in plain words, and what to do about it. */
export function SyncProblem({ error, address }: { error: unknown; address: string }) {
  const steps = error instanceof VaultError ? loginHelp(error.reason, placeOf(address)) : [];
  return (
    <div className="vt-warn" role="alert">
      <TriangleAlert aria-hidden />
      <div>
        <strong>It does not work yet.</strong> {errorText(error)}
        {steps.length > 0 && <Steps steps={steps} />}
      </div>
    </div>
  );
}

export function ReasonHelp({ reason, kind }: { reason: string | null; kind: Place["kind"] }) {
  const steps = reason ? loginHelp(reason, { kind, ssh: "", host: "" }) : [];
  return steps.length > 0 ? (
    <details className="vt-details">
      <summary>What to do</summary>
      <Steps steps={steps} />
    </details>
  ) : null;
}

/** The owner made the passphrase up: the server's warning, and a yes of its own. */
export function OwnPassphrase({ warning, ticked, onTick, disabled }: { warning: string; ticked: boolean; onTick: (on: boolean) => void; disabled: boolean }) {
  return (
    <div className="vt-warn" role="alert">
      <TriangleAlert aria-hidden />
      <div>
        {warning}
        <label className="vt-tick vt-own">
          <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} disabled={disabled} />
          <span>Nobody else ever wrote my passphrase. Use it.</span>
        </label>
      </div>
    </div>
  );
}

/** All warnings, and one box to tick. */
export function SyncWarnings({ warnings, ticked, onTick, disabled }: { warnings: string[]; ticked: boolean; onTick: (on: boolean) => void; disabled: boolean }) {
  return (
    <>
      <ul className="vt-statements">
        {warnings.map((w) => (
          <li key={w}>{w}</li>
        ))}
      </ul>
      <label className="vt-tick">
        <input type="checkbox" checked={ticked} onChange={(e) => onTick(e.target.checked)} disabled={disabled} />
        <span>I have read this.</span>
      </label>
    </>
  );
}
