import { Eye, EyeOff } from "lucide-react";
import { forwardRef, type InputHTMLAttributes, type TextareaHTMLAttributes, useState } from "react";
import { cx } from "../../lib/util";

/**
 * Password managers and spell checkers leave these fields alone. A secret is a text field drawn as dots, not
 * type="password": the browser would offer to save that in its own password store.
 */
export const PRIVATE = {
  "data-no-voice": "",
  autoComplete: "off",
  autoCorrect: "off",
  autoCapitalize: "none",
  spellCheck: false,
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-bwignore": "true",
  "data-form-type": "other",
  "data-gramm": "false",
} as const;

const canMask = typeof CSS !== "undefined" && CSS.supports?.("-webkit-text-security", "disc");

export const PlainInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement>>(function PlainInput(p, ref) {
  return <input ref={ref} type="text" {...PRIVATE} {...p} className={cx("input", p.className)} />;
});

export function PlainArea(p: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return <textarea {...PRIVATE} {...p} className={cx("textarea", p.className)} />;
}

/** Drawn as dots until "Show" is pressed. */
export const SecretInput = forwardRef<HTMLInputElement, InputHTMLAttributes<HTMLInputElement> & { what: string }>(function SecretInput({ what, ...p }, ref) {
  const [visible, setVisible] = useState(false);
  return (
    <span className="vt-secret-input">
      <input ref={ref} {...PRIVATE} {...p} type={visible || canMask ? "text" : "password"} className={cx("input vt-mono", !visible && "vt-masked", p.className)} />
      <button type="button" className="btn icon ghost sm" aria-label={visible ? `Hide ${what}` : `Show ${what}`} aria-pressed={visible} onClick={() => setVisible(!visible)}>
        {visible ? <EyeOff /> : <Eye />}
      </button>
    </span>
  );
});
