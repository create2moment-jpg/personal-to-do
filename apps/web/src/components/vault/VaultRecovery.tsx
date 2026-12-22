import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { errorText } from "../../lib/errors";
import { useVault, vault, VaultLocked } from "../../lib/vault";
import { answerProblem, OLD_CODE, questionProblem, QUESTIONS, type RecoveryDone, type RecoveryInfo, sameAnswer, setupReady } from "../../lib/vaultRecovery";
import { CodeCard, Field, NewPassphrase, Problems, randomWords, useTries } from "./RecoveryParts";
import { PlainInput, SecretInput } from "./fields";
import { OwnPassphrase } from "./SyncHelp";

const STATE = { off: "Off", on: "On", missing: "Works only on the computer where you set it up", unfit: "Do not rely on this code" } as const;

/** "Way back in" in the vault's settings: what it is now, set up, renew, turn off. */
export function WayBack({ start, onChangePassphrase, onSaved }: { start: boolean; onChangePassphrase: () => void; onSaved: () => void }) {
  const { status } = useVault();
  const [info, setInfo] = useState<RecoveryInfo | null>(null);
  const [problem, setProblem] = useState("");
  const [doing, setDoing] = useState<"" | "set" | "off">(start ? "set" : "");
  const [done, setDone] = useState<(RecoveryDone & { was: "set" | "off" }) | null>(null);
  const top = useRef<HTMLElement>(null);
  const load = useCallback(() => {
    vault.recovery().then(
      (i) => {
        setInfo(i);
        setProblem("");
      },
      (e: unknown) => !(e instanceof VaultLocked) && setProblem(errorText(e)),
    );
  }, []);
  useEffect(load, [load, status?.revision, status?.recovery]); // the sync can change it; asking is not a use of the vault
  useEffect(() => {
    if (start) top.current?.scrollIntoView({ block: "start" });
  }, [start]);
  const finish = (was: "set" | "off", d: RecoveryDone) => {
    setDone({ ...d, was });
    setDoing("");
    load();
    onSaved();
  };
  const state = info?.state ?? "off";
  const made = info?.made_at ? new Date(info.made_at).toLocaleDateString(undefined, { dateStyle: "medium" }) : "";
  return (
    <section className="vt-set" aria-labelledby="vt-s-back" ref={top}>
      <h3 id="vt-s-back">Way back in</h3>
      {problem && (
        <p className="vt-error" role="alert">
          {problem}
        </p>
      )}
      {done && (
        <div className="vt-note" role="status">
          <strong>{done.was === "off" ? "The way back in is off." : "The way back in is on."}</strong>{" "}
          {done.was === "off" ? "If you forget the passphrase now, nobody can help." : "Keep the message with the code. Forgot the passphrase? The locked page asks for the code and your answers."}
          {OLD_CODE[done.old_code_opens] && <p>{OLD_CODE[done.old_code_opens]}</p>}
          <div className="vt-actions">
            {done.old_code_opens === "current" && (
              <button type="button" className="btn sm" onClick={() => (setDone(null), onChangePassphrase())}>
                Choose a new passphrase…
              </button>
            )}
            <button type="button" className="btn sm" onClick={() => setDone(null)}>
              Understood
            </button>
          </div>
        </div>
      )}
      {info && (
        <div className="vt-rows">
          <div className="vt-setting">
            <span>
              {STATE[state]}
              <span className="vt-help">
                {state === "off" && "Optional. A code in your own mailbox and three questions of your own let you set a new passphrase if you forget yours. Without it nobody can help then."}
                {state === "on" && (
                  <>
                    With the code{made && ` of ${made}`} (mailbox <span translate="no">{info.email}</span>) and your three answers you can set a new passphrase on this computer.
                  </>
                )}
                {state === "missing" && "Its file does not travel with the Git sync. If you forget the passphrase, use the computer where you set it up. Setting it up here ends the code of that one."}
                {state === "unfit" && "The recovery file here does not belong to the vault as it is now: an older vault was opened, another computer has its own code, or the file is damaged. Make a new code, or turn it off."}
              </span>
              {info.waiting && !doing && <span className="vt-help">A new code was made but never typed back. It does not count. Make another one if you want to replace the old.</span>}
            </span>
            {!doing && (
              <span className="vt-actions">
                <button type="button" className="btn" onClick={() => (setDone(null), setDoing("set"))}>
                  {state === "off" ? "Set up…" : state === "missing" ? "Set up here…" : "New code…"}
                </button>
                {state !== "off" && (
                  <button type="button" className="btn" onClick={() => (setDone(null), setDoing("off"))}>
                    Turn off…
                  </button>
                )}
              </span>
            )}
          </div>
          {doing === "set" && <SetUp info={info} onDone={(d) => finish("set", d)} onClose={() => setDoing("")} />}
          {doing === "off" && <TurnOff onDone={(d) => finish("off", d)} onClose={() => setDoing("")} />}
        </div>
      )}
    </section>
  );
}

const STEPS = ["What it is", "Your questions", "Your mailbox", "The code", "Try it out"];

/** Five calm steps. Nothing in the vault changes before the last one; everything typed is gone when this closes. */
function SetUp({ info, onDone, onClose }: { info: RecoveryInfo; onDone: (d: RecoveryDone) => void; onClose: () => void }) {
  const renew = info.state !== "off";
  const [step, setStep] = useState(0);
  const [questions, setQuestions] = useState(() => Array.from({ length: QUESTIONS }, (_, i) => info.questions[i] ?? ""));
  const [answers, setAnswers] = useState<string[]>(() => Array<string>(QUESTIONS).fill(""));
  const [email, setEmail] = useState(info.email);
  const [current, setCurrent] = useState("");
  const [leaked, setLeaked] = useState(false);
  const [next, setNext] = useState("");
  const [own, setOwn] = useState(false);
  const [code, setCode] = useState("");
  const [typed, setTyped] = useState("");
  const [again, setAgain] = useState<string[]>(() => Array<string>(QUESTIONS).fill(""));
  const [busy, setBusy] = useState(false);
  const tries = useTries();
  const title = useRef<HTMLHeadingElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (!first.current) title.current?.focus();
    first.current = false;
  }, [step]);
  const put = (list: string[], at: number, text: string) => list.map((x, i) => (i === at ? text : x));
  const go = (to: number) => {
    tries.clear();
    setStep(to);
  };

  const ready = [
    true,
    setupReady(questions, answers),
    /^\S+@\S+$/.test(email.trim()) && current !== "" && (!leaked || next !== "") && tries.wait === 0,
    true,
    typed.trim() !== "" && again.every((a) => a.trim() !== "") && !(leaked && tries.warning && !own),
  ][step]!;
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready || busy) return;
    if (step === 0 || step === 1 || step === 3) return go(step + 1);
    tries.clear();
    if (step === 4) {
      const wrong = again.findIndex((a, i) => !sameAnswer(a, answers[i]!));
      if (wrong >= 0) return tries.setError(`Answer ${wrong + 1} is not the one you wrote before. Try again, or go back and choose one you will remember.`);
    }
    setBusy(true);
    try {
      if (step === 2) {
        setCode(await vault.recoveryBegin(current, email.trim(), questions.map((question, i) => ({ question, answer: answers[i]! }))));
        setCurrent("");
        setTyped("");
        setAgain(Array<string>(QUESTIONS).fill(""));
        setStep(3);
      } else onDone(await vault.recoveryConfirm(typed, leaked ? next : undefined, own));
    } catch (err) {
      tries.take(err, "No answer came. Try it again: nothing is done twice.");
    }
    setBusy(false);
  };
  return (
    <form className="vt-form vt-change" onSubmit={(e) => void submit(e)} onInput={() => vault.typing()} aria-label="Set up the way back in" autoComplete="off">
      <div>
        <p className="vt-help">
          Step {step + 1} of {STEPS.length}
        </p>
        <h4 className="vt-step" tabIndex={-1} ref={title}>
          {STEPS[step]}
        </h4>
      </div>
      {step === 0 && (
        <>
          <ul className="vt-statements">
            <li>
              If you forget the passphrase, you set a new one with <strong>a code from your mailbox and the answers to three questions</strong> of your own. Both are needed; one alone opens nothing.
            </li>
            <li>This app sends nothing and contacts nobody. Your own mail program opens with a message to yourself, or you copy or print the code.</li>
            <li>It works on this computer. Another computer that shares the vault cannot use this code.</li>
            <li>Setting it up asks for the passphrase you have now.</li>
          </ul>
          <div className="vt-warn">
            <div>
              <strong>What it cannot do</strong>
              <ul className="vt-statements">
                <li>Whoever can read your mailbox, has a copy of these files and knows or guesses the answers can open the vault.</li>
                <li>Without the passphrase, and without the code and the answers, nobody can open it. Nobody can help then.</li>
                <li>Once it is on, every computer that shares this vault needs this version of the app or a newer one.</li>
              </ul>
            </div>
          </div>
        </>
      )}
      {step === 1 && (
        <>
          <p className="vt-warn">
            <span>
              Somebody with your mailbox and a copy of these files can try answers as fast as their computers allow. Answers that family, friends or the internet know protect nothing. <strong>Your questions can be read without the passphrase</strong>, so give nothing away in them.
            </span>
          </p>
          <p className="vt-help">
            Ask for something nobody else knows and you will still know in ten years, and answer with a full sentence. For example: “What did I think, but never say, on my first day at …?” Capitals, accents, spaces and full stops do not matter later; the words do.
          </p>
          {questions.map((q, i) => {
            const bad = answerProblem(i, questions, answers);
            const twice = questionProblem(i, questions);
            return (
              <fieldset key={i} className="vt-fields vt-pair">
                <Field label={`Question ${i + 1}`} problem={twice}>
                  <PlainInput value={q} maxLength={200} onChange={(e) => setQuestions(put(questions, i, e.target.value))} />
                </Field>
                <Field label={`Answer ${i + 1}`} problem={bad}>
                  <SecretInput what={`answer ${i + 1}`} value={answers[i]} maxLength={200} onChange={(e) => setAnswers(put(answers, i, e.target.value))} />
                </Field>
              </fieldset>
            );
          })}
        </>
      )}
      {step === 2 && (
        <>
          <Field label="Your e-mail address" help="Kept inside the encrypted vault. The locked page shows only its first letters, like “j…@g…”. Protect this mailbox well: a strong password of its own and a second step at sign-in.">
            <PlainInput inputMode="email" value={email} onChange={(e) => setEmail(e.target.value)} readOnly={busy} />
          </Field>
          <label className="vt-field">
            The passphrase of now
            <SecretInput what="current passphrase" value={current} onChange={(e) => setCurrent(e.target.value)} readOnly={busy} />
          </label>
          {renew && <Leaked on={leaked} onChange={setLeaked} busy={busy} />}
          {renew && leaked && <NewPassphrase suggest={randomWords} busy={busy} tries={tries} own={own} onOwn={setOwn} onChoose={setNext} />}
        </>
      )}
      {step === 3 && (
        <>
          <CodeCard code={code} email={email.trim()} />
          <p className="vt-help">
            Do this now, while the vault is open: if it locks, the code is gone and you begin again. {renew ? "Until the next step is done, the old code stays valid." : "Nothing is switched on before the next step."}
          </p>
        </>
      )}
      {step === 4 && (
        <>
          <p className="vt-help">Take the code from the message or the paper, not from memory of this page. {leaked && "The new passphrase is valid as soon as this is done."}</p>
          <label className="vt-field">
            The code
            <PlainInput className="vt-mono" value={typed} onChange={(e) => setTyped(e.target.value)} readOnly={busy} />
          </label>
          {questions.map((q, i) => (
            <label key={i} className="vt-field">
              <span className="vt-question" translate="no">
                {q}
              </span>
              <SecretInput what={`answer ${i + 1}`} value={again[i]} onChange={(e) => setAgain(put(again, i, e.target.value))} readOnly={busy} />
            </label>
          ))}
          {leaked && tries.warning && <OwnPassphrase warning={tries.warning} ticked={own} onTick={setOwn} disabled={busy} />}
        </>
      )}
      <Problems tries={tries} />
      <div className="vt-foot">
        <button className="btn primary" disabled={!ready || busy}>
          {busy ? (step === 2 ? "Making the code…" : "Saving…") : step === 2 && tries.wait > 0 ? `Wait ${tries.wait} s` : ["Go on", "Go on", "Make the code", "I have it: try it out", renew ? "Use the new code" : "Turn it on"][step]}
        </button>
        {step > 0 && (
          <button type="button" className="btn" disabled={busy} onClick={() => go(step === 3 ? 1 : step - 1)}>
            Back
          </button>
        )}
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
      {busy && <p className="vt-help">This takes a few seconds on purpose: it is what makes guessing slow.</p>}
    </form>
  );
}

function Leaked({ on, onChange, busy }: { on: boolean; onChange: (on: boolean) => void; busy: boolean }) {
  return (
    <label className="vt-tick">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} disabled={busy} />
      <span>
        My code may have leaked: choose a new passphrase too.
        <span className="vt-help vt-below">Only a new passphrase shuts out somebody who has the old code, the answers and an old copy of the files.</span>
      </span>
    </label>
  );
}

function TurnOff({ onDone, onClose }: { onDone: (d: RecoveryDone) => void; onClose: () => void }) {
  const [current, setCurrent] = useState("");
  const [leaked, setLeaked] = useState(false);
  const [next, setNext] = useState("");
  const [own, setOwn] = useState(false);
  const [busy, setBusy] = useState(false);
  const tries = useTries();
  const ready = current !== "" && (!leaked || next !== "") && !busy && tries.wait === 0 && !(leaked && tries.warning && !own);
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    tries.clear();
    try {
      onDone(await vault.recoveryOff(current, leaked ? next : undefined, own));
    } catch (err) {
      setBusy(false);
      tries.take(err, "No answer came, so it is not certain whether it is off. Lock the vault, open it and look here again.");
    }
  };
  return (
    <form className="vt-form vt-change" onSubmit={(e) => void submit(e)} aria-label="Turn off the way back in" autoComplete="off">
      <p className="vt-help">After this, nobody can help if you forget the passphrase. The entries in the vault stay as they are.</p>
      <label className="vt-field">
        The passphrase of now
        <SecretInput what="current passphrase" value={current} onChange={(e) => setCurrent(e.target.value)} autoFocus readOnly={busy} />
      </label>
      <Leaked on={leaked} onChange={setLeaked} busy={busy} />
      {leaked && <NewPassphrase suggest={randomWords} busy={busy} tries={tries} own={own} onOwn={setOwn} onChoose={setNext} />}
      <Problems tries={tries} />
      <div className="vt-foot">
        <button className="btn primary" disabled={!ready}>
          {busy ? "Turning off…" : tries.wait > 0 ? `Wait ${tries.wait} s` : "Turn it off"}
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={onClose}>
          Cancel
        </button>
      </div>
    </form>
  );
}
