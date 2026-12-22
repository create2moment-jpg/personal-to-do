import { Copy, Mail, Printer, ShieldAlert } from "lucide-react";
import { cloneElement, type ReactElement, type ReactNode, useCallback, useId, useState } from "react";
import { createPortal, flushSync } from "react-dom";
import { errorText } from "../../lib/errors";
import { vault, VaultError, VaultLocked } from "../../lib/vault";
import { HOW_TO_USE, mailLink } from "../../lib/vaultRecovery";
import { OwnPassphrase } from "./SyncHelp";
import { useSecond } from "./VaultClip";
import { ChoosePassphrase } from "./VaultGate";
import { failed } from "./VaultEntry";

/** What went wrong with a form that has a passphrase, a code or answers in it, with the waiting time after wrong tries. */
export function useTries() {
  const [error, setError] = useState("");
  const [until, setUntil] = useState(0);
  const [costly, setCostly] = useState(0);
  const [warning, setWarning] = useState(""); // the new passphrase is made up, and the sync is on
  const now = useSecond(until > 0);
  const wait = Math.max(0, Math.ceil((until - now) / 1000));
  const clear = useCallback(() => {
    setError("");
    setCostly(0);
  }, []);
  const take = (e: unknown, noAnswer: string) => {
    if (e instanceof VaultLocked) return;
    if (e instanceof VaultError && e.code === "TooManyAttemptsError") setUntil(Date.now() + e.retryAfter * 1000);
    else if (e instanceof VaultError && e.code === "OwnPassphraseError") setWarning(e.message);
    else if (e instanceof VaultError && e.code === "VaultCostlyError") setCostly(e.needsMb);
    else setError(e instanceof VaultError && e.status === 0 ? noAnswer : errorText(e));
  };
  return { error, setError, wait, costly, setCostly, warning, setWarning, clear, take };
}
export type Tries = ReturnType<typeof useTries>;

export function Problems({ tries, onAnyway }: { tries: Tries; onAnyway?: () => void }) {
  return (
    <>
      {tries.error && (
        <p className="vt-error" role="alert">
          {tries.error}
        </p>
      )}
      {tries.wait > 0 && (
        <p className="vt-error" role="alert">
          Too many wrong tries. You can try again in {tries.wait} s.
        </p>
      )}
      {tries.costly > 0 && onAnyway && (
        <div className="vt-warn" role="alert">
          <ShieldAlert aria-hidden />
          <div>
            This file was made on a much faster computer, or somebody made it to block yours. Opening needs about {tries.costly.toLocaleString("en")} MB of memory.
            <div className="vt-actions">
              <button type="button" className="btn sm" onClick={onAnyway}>
                Go on anyway
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  );
}

/** A field whose help and problem are read out after its name, not as a part of it. */
export function Field({ label, help, problem, children }: { label: ReactNode; help?: ReactNode; problem?: string; children: ReactElement }) {
  const id = useId();
  return (
    <div className="vt-field">
      <label className="vt-field">
        {label}
        {cloneElement(children, { "aria-describedby": help || problem ? id : undefined, "aria-invalid": problem ? true : undefined })}
      </label>
      {(help || problem) && (
        <span id={id} className={problem ? "vt-error" : "vt-help"}>
          {problem || help}
        </span>
      )}
    </div>
  );
}

/** A new passphrase as part of another step. */
export function NewPassphrase({ suggest, busy, tries, own, onOwn, onChoose }: { suggest: () => Promise<{ value: string; bits?: number }>; busy: boolean; tries: Tries; own: boolean; onOwn: (on: boolean) => void; onChoose: (p: string) => void }) {
  const { setWarning } = tries;
  const choose = useCallback(
    (p: string) => {
      onChoose(p);
      setWarning(""); // another passphrase, another question
      onOwn(false);
    },
    [onChoose, onOwn, setWarning],
  );
  return (
    <>
      <ChoosePassphrase label="The new passphrase" busy={busy} onChoose={choose} suggest={suggest} />
      {tries.warning && <OwnPassphrase warning={tries.warning} ticked={own} onTick={onOwn} disabled={busy} />}
    </>
  );
}
export const randomWords = () => vault.generate({ kind: "words", words: 6, separator: "-", length: 20, groups: ["lower"], avoid_look_alikes: false });

/** The code, and the three ways to keep it. It is nowhere else: gone with this part of the page. */
export function CodeCard({ code, email }: { code: string; email: string }) {
  const [paper, setPaper] = useState(false);
  const mail = () => {
    const a = document.createElement("a"); // made on the click and never part of the page
    a.href = mailLink(email, code);
    a.target = "_blank"; // a mail site opens beside this page, not in place of it
    a.rel = "noopener noreferrer";
    a.click();
  };
  const print = () => {
    flushSync(() => setPaper(true));
    window.print();
    setPaper(false);
  };
  return (
    <div className="vt-block">
      <div className="vt-label" id="vt-code">
        Your recovery code
      </div>
      <div className="vt-code" role="group" aria-labelledby="vt-code" translate="no">
        {code.split("-").map((part, i, all) => (
          <span key={i} className="vt-word">
            {part}
            {i < all.length - 1 && <i>-</i>}
          </span>
        ))}
      </div>
      <p className="vt-help">Shown only now. The app does not keep it and cannot show it again.</p>
      <div className="vt-actions">
        {email && (
          <button type="button" className="btn primary" onClick={mail}>
            <Mail /> Open my mail program
          </button>
        )}
        <button type="button" className="btn" onClick={() => void vault.copyShown(code, "Recovery code").catch(failed)}>
          <Copy /> Copy
        </button>
        <button type="button" className="btn" onClick={print}>
          <Printer /> Print
        </button>
      </div>
      <p className="vt-help">
        {email ? (
          <>
            Your own mail program opens with a message to <span translate="no">{email}</span>. Press Send there: this app sends nothing. The copy leaves the clipboard after 30 seconds.
          </>
        ) : (
          "This app sends nothing. The copy leaves the clipboard after 30 seconds."
        )}
      </p>
      {paper &&
        createPortal(
          <div className="vt-print">
            <h1>Recovery code for my vault</h1>
            <p>
              <code>{code}</code>
            </p>
            {HOW_TO_USE.map((t) => (
              <p key={t}>{t}</p>
            ))}
          </div>,
          document.body,
        )}
    </div>
  );
}
