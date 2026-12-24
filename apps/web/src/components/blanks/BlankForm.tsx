/** One field per blank, the text as it will be copied, and Copy (Enter). Nothing is run. */
import { Clipboard } from "lucide-react";
import { type FormEvent, type KeyboardEvent, type ReactNode, useMemo, useRef, useState } from "react";
import { fillBlanks, hasLineEnd, lastValues, parseBlanks, rememberValues } from "../../lib/blanks";

const MASK = "••••••";

/** "who_else" as a person reads it: "Who else". */
const words = (name: string) => name.replace(/_+/g, " ").trim().replace(/^./, (c) => c.toUpperCase()) || name;

/**
 * `act`: the form's button does something else than copying, and `onCopy` then gets every value. The form is sent once:
 * it takes another press only when `onCopy` answers false (it failed; what was typed stays).
 */
export function BlankForm({ text, title, locked = false, notes, act, onCopy }: { notes?: string[]; text: string; title: string; locked?: boolean; act?: { label: string; icon: ReactNode; hint: ReactNode; shown?: (values: Record<string, string>) => string; cancel?: () => void }; onCopy: (filled: string, values: Record<string, string>) => void | false | Promise<void | false> }) {
  const blanks = useMemo(() => parseBlanks(text), [text]);
  const [values, setValues] = useState<Record<string, string>>(() => {
    const last = locked ? {} : lastValues(text);
    return Object.fromEntries(
      blanks.map((b) => {
        const kept = b.secret ? undefined : last[b.name];
        if (b.options) return [b.name, kept !== undefined && b.options.includes(kept) ? kept : b.options[0]!];
        return [b.name, kept ?? b.def ?? ""];
      }),
    );
  });
  const [pasteLost, setPasteLost] = useState(false);
  const seen = Object.fromEntries(blanks.map((b) => [b.name, b.secret && values[b.name] ? MASK : values[b.name]!]));
  const shown = act?.shown ? act.shown(seen) : fillBlanks(text, seen);
  const set = (name: string, value: string) => setValues((v) => ({ ...v, [name]: value }));

  const sent = useRef(false);
  const [waiting, setWaiting] = useState(false);
  const submit = async (e?: FormEvent) => {
    e?.preventDefault();
    if (sent.current) return;
    sent.current = true;
    if (!locked) rememberValues(text, values, notes);
    // called at once, not after a wait: a copy must happen in the key press or click itself
    const done = onCopy(fillBlanks(text, values), Object.fromEntries(blanks.filter((b) => act || !b.secret).map((b) => [b.name, values[b.name]!])));
    if (done instanceof Promise) setWaiting(true);
    if ((done instanceof Promise ? await done : done) !== false) return;
    sent.current = false;
    setWaiting(false);
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.target instanceof HTMLButtonElement) return;
    e.preventDefault();
    if (!e.repeat) void submit(); // Enter held down from the list must not copy unseen
  };

  return (
    <form className="blank-form" onSubmit={submit} onKeyDown={onKeyDown}>
      <h3>{title}</h3>
      {blanks.map((b, i) => {
        // in a command the name is part of the code; in a prompt or a template it is a question
        const name = act ? words(b.name) : b.name;
        return (
        <label key={b.name} className="lc-field">
          <span>{act ? name : <code>{name}</code>}</span>
          {b.options ? (
            <select className="input" aria-label={name} autoFocus={i === 0} value={values[b.name]} onChange={(e) => set(b.name, e.target.value)}>
              {b.options.map((o) => (
                <option key={o}>{o}</option>
              ))}
            </select>
          ) : b.secret ? (
            <input
              className="input"
              type="password"
              autoComplete="new-password"
              aria-label={name}
              autoFocus={i === 0}
              value={values[b.name]}
              onChange={(e) => set(b.name, e.target.value)}
              onPaste={(e) => setPasteLost(hasLineEnd(e.clipboardData.getData("text")))} // a password field drops line ends
            />
          ) : (
            <textarea className="input" rows={Math.min(4, values[b.name]!.split("\n").length)} spellCheck={false} aria-label={name} autoFocus={i === 0} value={values[b.name]} onChange={(e) => set(b.name, e.target.value)} />
          )}
        </label>
        );
      })}
      <pre className="blank-preview" aria-label="Preview">
        {shown}
      </pre>
      {blanks.some((b) => hasLineEnd(values[b.name]!)) && (
        <p className="blank-warn" role="alert">
          A value holds a line end: pasted into a terminal, what follows it can run as a separate command.
        </p>
      )}
      {pasteLost && (
        <p className="blank-warn" role="alert">
          What you pasted held a line end. The password field left it out: check the value.
        </p>
      )}
      <div className="lc-foot">
        <span className="faint">
          {act?.hint ?? "Copied as shown, nothing is escaped or run."}
          {blanks.some((b) => !b.options && !b.secret) ? " Shift+Enter: a new line in a value." : ""}
          {blanks.some((b) => b.secret) ? ` Hidden values are ${act ? "used" : "copied"} in full and not remembered.` : ""}
        </span>
        {act?.cancel && (
          <button type="button" className="btn ghost" disabled={waiting} onClick={act.cancel}>
            Cancel
          </button>
        )}
        <button type="submit" className="btn primary" autoFocus={blanks.length === 0} aria-disabled={waiting || undefined}>
          {act ? act.icon : <Clipboard />} {act?.label ?? "Copy"}
        </button>
      </div>
    </form>
  );
}

export async function copyText(text: string, done: () => void, failed: () => void): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    done();
  } catch {
    failed();
  }
}
