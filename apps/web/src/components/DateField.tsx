import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";

/** A date the app will accept: complete, and in a plausible year (the server refuses the rest). */
export function isPlausibleDate(v: string): boolean {
  const m = /^(\d{4,6})-(\d{2})-(\d{2})$/.exec(v);
  if (!m) return false;
  const y = Number(m[1]);
  return y >= 2000 && y <= 2100;
}

/**
 * A date input that saves once, when the date is complete: on blur or Enter, or shortly after a
 * full date in a plausible year has been entered. The browser fires `change` for every year it
 * can read while you type (0002, 0020, 0202 …); those half-typed years are never saved, and the
 * input is never keyed by its value, so it keeps focus while you type.
 *
 * `onCommit(null)` means the field was cleared. With `resetAfterCommit` the field empties after
 * saving (a "set this on everything" field), so the same date can be applied again.
 */
export function DateField({
  value,
  onCommit,
  label,
  className = "input",
  disabled,
  resetAfterCommit,
}: {
  value: string | null;
  onCommit: (value: string | null) => void;
  label: string;
  className?: string;
  disabled?: boolean;
  resetAfterCommit?: boolean;
}) {
  const [text, setText] = useState(value ?? "");
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const lastSent = useRef(value ?? "");
  const commitRef = useRef(onCommit);
  commitRef.current = onCommit;

  useEffect(() => {
    setText(value ?? "");
    lastSent.current = value ?? "";
  }, [value]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const send = (v: string) => {
    clearTimeout(timer.current);
    if (v === lastSent.current) return;
    lastSent.current = resetAfterCommit ? (value ?? "") : v;
    commitRef.current(v || null);
    if (resetAfterCommit) setText(value ?? "");
  };

  return (
    <input
      type="date"
      className={className}
      aria-label={label}
      disabled={disabled}
      value={text}
      onChange={(e) => {
        const v = e.target.value;
        setText(v);
        clearTimeout(timer.current);
        if (v && isPlausibleDate(v)) timer.current = setTimeout(() => send(v), 700);
      }}
      onBlur={() => {
        clearTimeout(timer.current);
        if (text === "" || isPlausibleDate(text)) send(text);
        else {
          toast.error("That date is not valid", { description: "Dates must fall between the years 2000 and 2100. Check the year." });
          setText(value ?? "");
        }
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") (e.target as HTMLInputElement).blur();
      }}
    />
  );
}
