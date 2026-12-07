import { useEffect, useState } from "react";
import { toast } from "sonner";
import { cx } from "../lib/util";
import { parseTimeInput } from "../lib/timeInput";

const VALID = /^([01]\d|2[0-3]):[0-5]\d$/;

/** A 24-hour time (HH:MM). The browser's own time input follows the browser's language, so a
 *  24-hour workspace showed "08:30 AM"; this always shows what the rest of the app shows. */
export function TimeField({
  value,
  onChange,
  disabled,
  label = "Time",
  className,
  style,
}: {
  value: string;
  onChange: (hhmm: string) => void;
  disabled?: boolean;
  label?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [draft, setDraft] = useState(value);
  useEffect(() => setDraft(value), [value]);
  const bad = draft !== "" && !VALID.test(draft) && !parseTimeInput(draft); // "9am" is fine: it is read on blur
  return (
    <input
      className={cx("input", bad && "invalid", className)}
      style={{ width: 84, ...style }}
      type="text"
      inputMode="numeric"
      autoComplete="off"
      placeholder="HH:MM"
      maxLength={8}
      value={draft}
      disabled={disabled}
      aria-label={label}
      aria-invalid={bad || undefined}
      onChange={(e) => {
        const v = e.target.value.replace(/[^\d:.apmnoAPMNO ]/g, "");
        setDraft(v);
        if (VALID.test(v)) onChange(v);
      }}
      onBlur={() => {
        const v = parseTimeInput(draft) ?? "";
        if (VALID.test(v)) {
          setDraft(v);
          if (v !== value) onChange(v);
        } else {
          if (draft.trim()) toast.error(`“${draft.trim()}” is not a time`, { description: "Use 14:30, 9am or 930." });
          setDraft(value);
        }
      }}
    />
  );
}
