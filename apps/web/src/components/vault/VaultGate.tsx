import { ArchiveRestore, KeyRound, Lock, Pencil, RefreshCw, ShieldAlert } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/errors";
import { isDirty, useVault, vault, VaultError, VaultLocked, type VaultVersion } from "../../lib/vault";
import { cx } from "../../lib/util";
import { SecretInput } from "./fields";
import { useSecond } from "./VaultClip";

export function Gate({ icon, title, lead, children, wide, make }: { icon: ReactNode; title: string; lead: ReactNode; children: ReactNode; wide?: boolean; make?: boolean }) {
  return (
    <div className="vt-gate" data-no-voice="">
      <section className={cx("card vt-gate-card", wide && "wide", make && "vt-make")} aria-label={title}>
        <span className="vt-gate-icon" aria-hidden>
          {icon}
        </span>
        <h1 className="vt-gate-title">{title}</h1>
        <p className="vt-gate-lead">{lead}</p>
        {children}
      </section>
    </div>
  );
}

// ---- create

const OTHER_STATEMENTS = [
  "Write the passphrase on paper and keep it somewhere safe, not with the laptop.",
  "While the vault is open, anyone at this computer and any malicious program can read it.",
  "Old copies open with the old passphrase, also after you change it. So choose a strong one now.",
  "This vault has not been audited like established password managers. Bank and main e-mail logins are better kept there.",
];

/** The generated words come first; an own passphrase is a step of its own, with the reason against it, typed twice. */
export function ChoosePassphrase({ suggest, busy, onChoose, label }: { suggest: () => Promise<{ value: string; bits?: number }>; busy: boolean; onChoose: (passphrase: string) => void; label: string }) {
  const [made, setMade] = useState<{ value: string; bits?: number }>({ value: "" });
  const [own, setOwn] = useState(false);
  const sync = useVault().status?.sync?.state;
  const synced = sync !== undefined && sync !== "off";
  const [first, setFirst] = useState("");
  const [again, setAgain] = useState("");
  const [error, setError] = useState("");
  const ask = useRef(suggest);
  const other = useCallback(() => {
    setError("");
    ask.current().then(setMade, (e: unknown) => setError(errorText(e)));
  }, []);
  useEffect(other, [other]);
  const chosen = own ? (first === again ? first : "") : made.value;
  const tell = useRef(onChoose);
  tell.current = onChoose;
  useEffect(() => tell.current(chosen), [chosen]);
  const differ = own && again !== "" && first !== again;

  if (!own) {
    return (
      <div className="vt-block">
        <div className="vt-label" id="vt-words">
          {label}: six random words
        </div>
        <div className="vt-words" role="group" aria-labelledby="vt-words" translate="no">
          {made.value ? (
            made.value.split("-").map((w, i, all) => (
              <span key={i} className="vt-word">
                {w}
                {i < all.length - 1 && <i>-</i>}
              </span>
            ))
          ) : (
            <span className="faint">{error ? "No words yet" : "…"}</span>
          )}
        </div>
        {error && (
          <p className="vt-error" role="alert">
            {error}
          </p>
        )}
        <p className="vt-help">
          Write the words down with the hyphens between them. You type them each time you open the vault.
          {made.bits ? ` Drawn at random: ${Math.round(made.bits)} bits.` : ""}
        </p>
        <div className="vt-actions">
          <button type="button" className="btn sm" onClick={other} disabled={busy}>
            <RefreshCw /> Other words
          </button>
          <button type="button" className="btn sm ghost" onClick={() => setOwn(true)} disabled={busy}>
            Use my own passphrase
          </button>
        </div>
      </div>
    );
  }
  return (
    <div className="vt-block">
      <p className="vt-warn">
        <ShieldAlert aria-hidden />
        <span>
          People choose what others can guess: names, quotes, keyboard rows. If the file is ever copied, a program can try millions of such guesses. Random words do not have this weakness.
        </span>
      </p>
      <label className="vt-field">
        Your own passphrase
        <SecretInput what="passphrase" value={first} onChange={(e) => setFirst(e.target.value)} autoFocus disabled={busy} />
        <span className="vt-help">{synced ? "At least 30 characters that nobody else would write, because a copy is kept in the Git repository." : "At least 16 characters, at least 8 different ones."}</span>
      </label>
      <label className="vt-field">
        The same again
        <SecretInput what="repeated passphrase" value={again} onChange={(e) => setAgain(e.target.value)} disabled={busy} aria-invalid={differ} />
        {differ && <span className="vt-error">The two are not the same yet.</span>}
      </label>
      <div className="vt-actions">
        <button
          type="button"
          className="btn sm"
          disabled={busy}
          onClick={() => {
            setOwn(false);
            setFirst("");
            setAgain("");
          }}
        >
          Back to the random words
        </button>
      </div>
    </div>
  );
}

export function CreateVault({ onOther }: { onOther: () => void }) {
  const [chosen, setChosen] = useState("");
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = understood && !busy && chosen !== "";
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    setError("");
    try {
      await vault.create(chosen);
    } catch (err) {
      setBusy(false);
      setError(errorText(err));
      if (err instanceof VaultError && (err.status === 409 || err.status === 0)) await vault.refreshStatus().catch(() => undefined); // made after all: the answer got lost
    }
  };
  return (
    <Gate
      make
      icon={<KeyRound />}
      title="Make your vault"
      lead="Passwords, keys and private notes in one encrypted file on this computer. Search, the assistant, exports and logs never see it."
    >
      <form onSubmit={(e) => void submit(e)} className="vt-form" autoComplete="off">
        <div className="vt-columns">
          <ChoosePassphrase label="Your passphrase" busy={busy} onChoose={setChosen} suggest={() => vault.suggest().then((value) => ({ value }))} />
          <div className="vt-promises">
            <label className="vt-tick">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} disabled={busy} />
              <span>
                <strong>If I forget this passphrase, everything in the vault is lost.</strong> Nobody can recover it, and there is no reset, unless you set up a way back in afterwards.
              </span>
            </label>
            <ul className="vt-statements">
              {OTHER_STATEMENTS.map((s) => (
                <li key={s}>{s}</li>
              ))}
            </ul>
          </div>
        </div>
        {error && (
          <p className="vt-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn primary vt-go" disabled={!ready}>
          {busy ? "Making the vault…" : "Make the vault"}
        </button>
        {busy && <p className="vt-help">This takes a few seconds on purpose: it is what makes guessing slow.</p>}
      </form>
      <button type="button" className="btn ghost" disabled={busy} onClick={onOther}>
        I have a vault on another computer
      </button>
    </Gate>
  );
}

// ---- unlock

interface PassphraseFormProps {
  version?: string;
  label: string;
  /** The words on the button. */
  go?: string;
  /** Something else is still missing. */
  blocked?: boolean;
  /** What to do with the passphrase, when it is not for opening the vault here. */
  run?: (passphrase: string, anyway: boolean) => Promise<void>;
  onOpen?: () => void;
}
/** Passphrase, waiting time after wrong tries, and the question about a costly file. Used for the vault, its versions and a copy from elsewhere. */
export function PassphraseForm({ version, label, go = "Open the vault", blocked = false, run, onOpen }: PassphraseFormProps) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [costly, setCostly] = useState(0);
  const field = useRef<HTMLInputElement>(null);
  const now = useSecond(until > 0);
  const wait = Math.max(0, Math.ceil((until - now) / 1000));
  useEffect(() => {
    if (!run) field.current?.focus();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useEffect(() => setCostly(0), [version]);

  const open = async (anyway: boolean) => {
    if (!text || busy || blocked || wait > 0) return;
    setBusy(true);
    setError("");
    setCostly(0);
    try {
      if (run) {
        await run(text, anyway);
        setBusy(false); // the form can stay: the other place may not have answered
      } else await vault.unlock(text, { ...(version ? { version } : {}), ...(anyway ? { open_anyway: true } : {}) });
      onOpen?.();
    } catch (e) {
      setBusy(false);
      if (e instanceof VaultError && e.code === "TooManyAttemptsError") setUntil(Date.now() + e.retryAfter * 1000);
      else if (e instanceof VaultError && e.code === "VaultCostlyError") setCostly(e.needsMb);
      else if (e instanceof VaultLocked) setError("The vault was locked in another window just now. Open it again.");
      else {
        setError(errorText(e));
        field.current?.select();
      }
    }
  };
  return (
    <form
      className="vt-form"
      onSubmit={(e) => {
        e.preventDefault();
        void open(false);
      }}
    >
      <label className="vt-field">
        {label}
        <SecretInput ref={field} what="passphrase" value={text} onChange={(e) => setText(e.target.value)} readOnly={busy} aria-invalid={error !== ""} />
      </label>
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
      {costly > 0 && (
        <div className="vt-warn" role="alert">
          <ShieldAlert aria-hidden />
          <div>
            This file was made on a much faster computer, or somebody made it to block yours. Opening needs about {costly.toLocaleString("en")} MB of memory. Open it anyway?
            <div className="vt-actions">
              <button type="button" className="btn sm" onClick={() => void open(true)}>
                Open it anyway
              </button>
              <button type="button" className="btn sm ghost" onClick={() => setCostly(0)}>
                Leave it closed
              </button>
            </div>
          </div>
        </div>
      )}
      <button className="btn primary vt-go" disabled={!text || busy || blocked || wait > 0}>
        {busy ? "Opening…" : wait > 0 ? `Wait ${wait} s` : go}
      </button>
    </form>
  );
}

export function UnlockVault({ onForgot }: { onForgot: () => void }) {
  const { status, drafts, changed } = useVault();
  const waiting = Object.values(drafts).some(isDirty);
  return (
    <Gate
      icon={<Lock />}
      title="The vault is locked"
      lead={status?.state === "unlocked" ? "It is open in another window. Each window asks for the passphrase once." : "Type your passphrase to open it in this window."}
    >
      {waiting && (
        <p className="vt-note unsaved">
          <Pencil aria-hidden />
          <span>What you typed and did not save is still here. You see it again after opening the vault.</span>
        </p>
      )}
      {changed && <PassphraseNow />}
      {!changed && (status?.sync?.reason === "unlock" || status?.sync?.reason === "not_checked") && <p className="vt-note">Sync with Git: {status.sync.message}</p>}
      <PassphraseForm label="Passphrase" />
      {status?.recovery && (
        <button type="button" className="btn ghost" onClick={onForgot}>
          Forgot your passphrase?
        </button>
      )}
      {status && status.versions.length > 0 && (
        <details className="vt-details">
          <summary>This vault file was not saved on this computer</summary>
          <p>Somebody or something put it there: a copy from another computer, a backup, a sync program. If your passphrase does not open it, you can go back to a version that was saved here.</p>
          <VersionPicker versions={status.versions.filter((v) => !v.current)} />
        </details>
      )}
      <details className="vt-details">
        <summary>I do not know the passphrase</summary>
        <p>{status?.recovery ? "" : "There is no reset on this computer. "}Look at the paper you wrote it on, and check the hyphens and spaces.</p>
        {status?.recovery ? (
          <p>With the code from your e-mail and your three answers you can set a new one: choose “Forgot your passphrase?”.</p>
        ) : (
          <p>Did you set up a way back in on another computer? Its code works only there: use “Forgot your passphrase?” on that one.</p>
        )}
        <p>
          Do you only know the passphrase from <strong>before the change</strong>? Then an older version can be opened: run <code>ppos vault set-aside</code> in a terminal on this computer. It deletes
          nothing. Then this page lists the older versions.
        </p>
      </details>
    </Gate>
  );
}

// ---- vault.age is not there, but versions are

export const versionDate = (v: VaultVersion) => (v.saved_at ? new Date(v.saved_at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) : "Date unknown");
export const fileSize = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`);

const newestFirst = (versions: VaultVersion[]) => [...versions].sort((a, b) => b.number - a.number);
export const newestReadable = (versions: VaultVersion[]) => newestFirst(versions).find((v) => v.readable)?.name ?? "";

export function VersionChoice({ versions, picked, onPick }: { versions: VaultVersion[]; picked: string; onPick: (name: string) => void }) {
  return (
    <fieldset className="vt-versions">
      <legend className="vt-label">Earlier versions</legend>
      {newestFirst(versions).map((v, i) => (
        <label key={v.name} className={cx("vt-version", picked === v.name && "active")}>
          <input type="radio" name="vault-version" value={v.name} checked={picked === v.name} disabled={!v.readable} onChange={() => onPick(v.name)} />
          <span>
            {versionDate(v)}
            {i === 0 && <span className="chip">Newest</span>}
          </span>
          <span className="faint">{v.readable ? fileSize(v.size) : "Cannot be read"}</span>
        </label>
      ))}
    </fieldset>
  );
}

/** Choose a version and type the passphrase it was saved with. It becomes the current file; what it replaces is kept. */
export function VersionPicker({ versions, onOpen }: { versions: VaultVersion[]; onOpen?: () => void }) {
  const [picked, setPicked] = useState(() => newestReadable(versions));
  return (
    <>
      <VersionChoice versions={versions} picked={picked} onPick={setPicked} />
      {picked && <PassphraseForm version={picked} label="The passphrase this version was saved with" onOpen={onOpen} />}
    </>
  );
}

export function VersionsOnly({ versions, onForgot }: { versions: VaultVersion[]; onForgot?: () => void }) {
  return (
    <Gate
      wide
      icon={<ArchiveRestore />}
      title="Nothing is lost"
      lead="The current vault file is not in its place, but its earlier versions are here. Choose one and type the passphrase it was saved with. It becomes the current vault again; the others stay."
    >
      <VersionPicker versions={versions} />
      {onForgot && (
        <button type="button" className="btn ghost" onClick={onForgot}>
          Forgot your passphrase?
        </button>
      )}
    </Gate>
  );
}

/** After a change of the passphrase: which one is valid now. */
export function PassphraseNow() {
  const { changed } = useVault();
  return (
    <div className="vt-note" role="status">
      <strong>{changed === "theirs" ? "The passphrase of the other computer is valid now." : "The new passphrase is valid now."}</strong>{" "}
      {changed === "locked" ? "The change was saved, and the vault was locked in the meantime: open it with the new one." : "Use it from now on, in every window."} Older versions and backups still open with
      the old passphrase. If somebody else knows the old one, change the passwords inside the vault too.
      <div className="vt-actions">
        <button type="button" className="btn sm" onClick={() => vault.changeSeen()}>
          Understood
        </button>
      </div>
    </div>
  );
}
