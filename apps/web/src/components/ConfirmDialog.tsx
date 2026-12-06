import { Check } from "lucide-react";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { cx } from "../lib/util";
import { Dialog } from "./primitives";
import "../styles/work-growth.css";

/** A small in-app confirmation (instead of the browser's confirm()). */
export function ConfirmDialog({
  open,
  title,
  children,
  confirmLabel = "Confirm",
  danger,
  busy,
  confirmDisabled,
  onConfirm,
  onClose,
}: {
  open: boolean;
  title: string;
  children?: ReactNode;
  confirmLabel?: string;
  danger?: boolean;
  busy?: boolean;
  confirmDisabled?: boolean;
  onConfirm: () => void | Promise<void>;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} label={title} width={460}>
      {open && (
        <div className="wg-dialog">
          <h3>{title}</h3>
          {children && <div className="wg-dialog-body">{children}</div>}
          <div className="wg-dialog-foot">
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
            <button type="button" className={cx("btn", danger ? "danger" : "primary")} disabled={busy || confirmDisabled} onClick={() => void onConfirm()}>
              {!danger && <Check />} {confirmLabel}
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** Ask for one line of text (a name, a number of minutes) with validation; replaces prompt(). */
export function TextPromptDialog({
  open,
  title,
  label,
  initial = "",
  submitLabel = "Save",
  placeholder,
  inputMode,
  validate,
  onSubmit,
  onClose,
}: {
  open: boolean;
  title: string;
  label: string;
  initial?: string;
  submitLabel?: string;
  placeholder?: string;
  inputMode?: "text" | "numeric";
  /** Return an error message, or null when the value is fine. */
  validate?: (value: string) => string | null;
  onSubmit: (value: string) => void | Promise<void>;
  onClose: () => void;
}) {
  return (
    <Dialog open={open} onClose={onClose} label={title} width={420}>
      {open && <PromptBody {...{ title, label, initial, submitLabel, placeholder, inputMode, validate, onSubmit, onClose }} />}
    </Dialog>
  );
}

function PromptBody({ title, label, initial, submitLabel, placeholder, inputMode, validate, onSubmit, onClose }: Omit<Parameters<typeof TextPromptDialog>[0], "open">) {
  const [value, setValue] = useState(initial ?? "");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const ref = useRef<HTMLInputElement>(null);
  useEffect(() => {
    ref.current?.focus();
    ref.current?.select();
  }, []);
  const submit = async () => {
    const problem = validate ? validate(value) : null;
    if (problem) return setError(problem);
    setBusy(true);
    try {
      await onSubmit(value);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <form
      className="wg-dialog"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>{title}</h3>
      <label className="wg-field">
        <span>{label}</span>
        <input ref={ref} className={cx("input", error && "invalid")} value={value} inputMode={inputMode} placeholder={placeholder} aria-invalid={!!error} onChange={(e) => (setValue(e.target.value), setError(null))} />
      </label>
      {error && (
        <div className="wg-error" role="alert">
          {error}
        </div>
      )}
      <div className="wg-dialog-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy}>
          {submitLabel}
        </button>
      </div>
    </form>
  );
}
