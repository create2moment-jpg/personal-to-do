import { type ReactNode, useId } from "react";
import { cx } from "../../lib/util";
import { rowMeta } from "../../lib/settingsRegistry";

/** The building blocks of the Settings screens: grouped inset lists, rows, and the controls that sit in them. */

export function Group({ title, footer, children, id }: { title?: string; footer?: ReactNode; children: ReactNode; id?: string }) {
  return (
    <section className="sx-group" id={id} aria-label={title}>
      {title && <h2 className="sx-group-title">{title}</h2>}
      <div className="sx-list">{children}</div>
      {footer && <p className="sx-foot">{footer}</p>}
    </section>
  );
}

interface RowProps {
  /** Looked up in the settings registry: the label, help and search words live in one place. */
  id: string;
  /** Replaces the registry help (when it depends on the current value). */
  help?: ReactNode;
  label?: string;
  /** The control goes under the text instead of beside it. */
  stack?: boolean;
  /** Labelled by the row (switches, groups): the id of the label element is passed to the render function. */
  children: ReactNode | ((labelId: string) => ReactNode);
  className?: string;
}

export function Row({ id, help, label, stack, children, className }: RowProps) {
  const meta = rowMeta(id);
  const labelId = useId();
  const helpText = help === undefined ? meta.help : help;
  return (
    <div className={cx("sx-row", stack && "stack", className)} data-row-id={id}>
      <div className="sx-text">
        <div className="sx-label" id={labelId}>
          {label ?? meta.label}
        </div>
        {helpText ? <div className="sx-help">{helpText}</div> : null}
      </div>
      <div className="sx-control">{typeof children === "function" ? children(labelId) : children}</div>
    </div>
  );
}

/** An iOS-style switch: role="switch", aria-checked, Space / Enter toggles it. */
export function Switch({ checked, onChange, labelledBy, label, disabled }: { checked: boolean; onChange: (v: boolean) => void; labelledBy?: string; label?: string; disabled?: boolean }) {
  return (
    <button type="button" role="switch" className="sx-switch" aria-checked={checked} aria-labelledby={label ? undefined : labelledBy} aria-label={label} disabled={disabled} onClick={() => onChange(!checked)} />
  );
}

/** Segmented control: a group of toggle buttons (aria-pressed), named by `label`. */
export function Segmented<T extends string | number | boolean>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, ReactNode])[]; onChange: (v: T) => void }) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={String(v)} type="button" aria-pressed={value === v} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

/** A popup menu (native select, so it works with the keyboard and screen readers everywhere). */
export function Select<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: readonly (readonly [T, string])[]; onChange: (v: T) => void }) {
  return (
    <select className="sx-select" aria-label={label} value={value} onChange={(e) => onChange(e.target.value as T)}>
      {options.map(([v, text]) => (
        <option key={v} value={v}>
          {text}
        </option>
      ))}
    </select>
  );
}

/** − value + */
export function Stepper({ label, value, min, max, step = 1, format, onChange }: { label: string; value: number; min: number; max: number; step?: number; format?: (v: number) => string; onChange: (v: number) => void }) {
  const clamp = (v: number) => Math.min(max, Math.max(min, v));
  return (
    <div className="sx-stepper" role="group" aria-label={label}>
      <button type="button" aria-label={`Decrease ${label}`} disabled={value <= min} onClick={() => onChange(clamp(value - step))}>
        −
      </button>
      <output aria-live="polite">{format ? format(value) : value}</output>
      <button type="button" aria-label={`Increase ${label}`} disabled={value >= max} onClick={() => onChange(clamp(value + step))}>
        +
      </button>
    </div>
  );
}
