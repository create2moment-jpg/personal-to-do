import { LifeBuoy } from "lucide-react";
import { type FormEvent, useCallback, useEffect, useState } from "react";
import { errorText } from "../../lib/errors";
import { useVault, vault } from "../../lib/vault";
import type { RecoveryOffer } from "../../lib/vaultRecovery";
import { CodeCard, Field, NewPassphrase, Problems, useTries } from "./RecoveryParts";
import { PlainInput, SecretInput } from "./fields";
import { Gate, newestReadable, VersionChoice } from "./VaultGate";

const LOST = "No answer came, so it is not certain which passphrase is valid. Go back and try the new one first. If it does not open the vault, do this once more with the same code.";

/** "Forgot your passphrase?": code, answers and a new passphrase in one step, then a new code. Everything typed is gone with this page. */
export function ForgotPassphrase({ onClose }: { onClose: () => void }) {
  const { status, open } = useVault();
  const old = status?.state === "versions_only" ? status.versions : null;
  const [offer, setOffer] = useState<RecoveryOffer | null>(null);
  const [problem, setProblem] = useState("");
  const [code, setCode] = useState("");
  const [answers, setAnswers] = useState(["", "", ""]);
  const [next, setNext] = useState("");
  const [own, setOwn] = useState(false);
  const [version, setVersion] = useState(() => newestReadable(old ?? []));
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState<{ code: string | null } | null>(null);
  const tries = useTries();
  useEffect(() => {
    vault.recoveryOffer().then(setOffer, (e: unknown) => setProblem(errorText(e)));
  }, []);
  const words = useCallback(() => vault.suggest().then((value) => ({ value })), []);
  const ready = code.trim() !== "" && answers.every((a) => a.trim() !== "") && next !== "" && !busy && tries.wait === 0 && !(tries.warning && !own);

  // locked meanwhile, or opened in the ordinary way: nothing of this may stay on the screen
  useEffect(() => {
    if (done && !open) onClose();
  }, [done, open, onClose]);

  const reset = async (anyway: boolean) => {
    if (!ready) return;
    setBusy(true);
    tries.clear();
    try {
      const fresh = await vault.recoveryReset(code, answers, next, { own_passphrase_ok: own, ...(old ? { version } : {}), ...(anyway ? { open_anyway: true } : {}) });
      setCode("");
      setAnswers(["", "", ""]);
      setNext("");
      if (vault.get().open) setDone({ code: fresh });
      else onClose(); // the locked page says that the new passphrase is valid
    } catch (e) {
      tries.take(e, LOST);
    } finally {
      setBusy(false);
    }
  };

  if (done) return open ? <NewCode code={done.code} onClose={onClose} /> : null;
  return (
    <Gate wide icon={<LifeBuoy />} title="Forgot your passphrase?" lead="With the code from your e-mail and the answers to your three questions you set a new one. Everything in the vault stays.">
      {problem && (
        <p className="vt-error" role="alert">
          {problem}
        </p>
      )}
      {offer && !offer.available && <p className="vt-note">A way back in is not set up on this computer. If you set it up on another one, use it there.</p>}
      {offer?.available && (
        <form
          className="vt-form"
          autoComplete="off"
          onSubmit={(e: FormEvent) => {
            e.preventDefault();
            void reset(false);
          }}
        >
          {offer.from_elsewhere && (
            <p className="vt-warn">
              <span>This vault file was saved on another computer. If its passphrase was changed there, the code of this computer cannot open it. You will be told, and nothing is changed.</span>
            </p>
          )}
          {old && <VersionChoice versions={old} picked={version} onPick={setVersion} />}
          <Field
            label="The code"
            help={
              <>
                Look for “Recovery code for my vault” in the mailbox <span translate="no">{offer.email_hint}</span>
                {offer.made_at ? `, from ${new Date(offer.made_at).toLocaleDateString(undefined, { dateStyle: "medium" })}` : ""}. Small letters and missing hyphens are fine.
              </>
            }
          >
            <PlainInput className="vt-mono" value={code} onChange={(e) => setCode(e.target.value)} readOnly={busy} autoFocus />
          </Field>
          {offer.questions.map((q, i) => (
            <label key={i} className="vt-field">
              <span className="vt-question" translate="no">
                {q}
              </span>
              <SecretInput what={`answer ${i + 1}`} value={answers[i]} onChange={(e) => setAnswers(answers.map((a, n) => (n === i ? e.target.value : a)))} readOnly={busy} />
            </label>
          ))}
          <NewPassphrase suggest={words} busy={busy} tries={tries} own={own} onOwn={setOwn} onChoose={setNext} />
          <p className="vt-help">Older versions and backups stay, and still open with the passphrase they were saved with.</p>
          <Problems tries={tries} onAnyway={() => void reset(true)} />
          <button className="btn primary vt-go" disabled={!ready}>
            {busy ? "Opening with the code…" : tries.wait > 0 ? `Wait ${tries.wait} s` : "Set the new passphrase"}
          </button>
          {busy && <p className="vt-help">This takes up to 20 seconds on purpose: it is what makes guessing slow.</p>}
        </form>
      )}
      <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
        Back
      </button>
    </Gate>
  );
}

function NewCode({ code, onClose }: { code: string | null; onClose: () => void }) {
  const [typed, setTyped] = useState("");
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const tries = useTries();
  useEffect(() => {
    vault.recovery().then((i) => setEmail(i.email), () => undefined);
  }, []);
  if (!code) {
    return (
      <Gate wide icon={<LifeBuoy />} title="The new passphrase is valid" lead="A new code could not be made, so the code you just used stays valid. You can make a new one in the vault's settings, under “Way back in”.">
        <button type="button" className="btn primary vt-go" onClick={onClose}>
          Go to the vault
        </button>
      </Gate>
    );
  }
  const confirm = async (e: FormEvent) => {
    e.preventDefault();
    if (!typed.trim() || busy) return;
    setBusy(true);
    tries.clear();
    try {
      await vault.recoveryConfirm(typed);
      onClose();
    } catch (err) {
      setBusy(false);
      tries.take(err, "No answer came. Try it again: nothing is done twice.");
    }
  };
  return (
    <Gate wide icon={<LifeBuoy />} title="The new passphrase is valid" lead="Here is a new code for the same three questions. It counts once you have typed it back. Until then the code you just used stays valid.">
      <form className="vt-form" autoComplete="off" onSubmit={(e) => void confirm(e)}>
        <CodeCard code={code} email={email} />
        <label className="vt-field">
          Type the new code, from the message or the paper
          <PlainInput className="vt-mono" value={typed} onChange={(e) => (vault.typing(), setTyped(e.target.value))} readOnly={busy} />
        </label>
        <Problems tries={tries} />
        <button className="btn primary vt-go" disabled={!typed.trim() || busy}>
          {busy ? "Saving…" : "Use the new code from now on"}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          Keep the code I just used
        </button>
      </form>
    </Gate>
  );
}
