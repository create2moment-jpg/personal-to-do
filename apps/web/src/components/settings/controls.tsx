import { ChevronRight, Info } from "lucide-react";
import { createContext, type ReactNode, useContext, useId, useState, useSyncExternalStore } from "react";
import { cx } from "../../lib/util";
import { rowMeta } from "../../lib/settingsRegistry";
import { ROW_STATE, type Snapshot } from "../../lib/settingsState";

/** What the rows need to know about the whole of Settings: which differ from their default, and how to put one back. */
export interface SxContextValue {
  snap: Snapshot;
  changed: ReadonlySet<string>;
  reset: (id: string) => void;
}
export const SxContext = createContext<SxContextValue | null>(null);

/* ---- the folded "Advanced" card of a category: open state is remembered per category (this browser) ---- */
const ADV_KEY = "ppos.settings.advanced.v1";
const advListeners = new Set<() => void>();
let advCache: Record<string, boolean> | null = null;
function advRead(): Record<string, boolean> {
  if (advCache) return advCache;
  try {
    const raw = JSON.parse(localStorage.getItem(ADV_KEY) ?? "{}") as Record<string, unknown>;
    advCache = Object.fromEntries(Object.entries(raw).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>;
  } catch {
    advCache = {};
  }
  return advCache;
}
export function setAdvancedOpen(cat: string, open: boolean) {
  advCache = { ...advRead(), [cat]: open };
  try {
    localStorage.setItem(ADV_KEY, JSON.stringify(advCache));
  } catch {
    /* kept for this page only */
  }
  advListeners.forEach((l) => l());
}
export const isAdvancedOpen = (cat: string) => advRead()[cat] === true;
const useAdvancedOpen = (cat: string) =>
  useSyncExternalStore(
    (l) => {
      advListeners.add(l);
      return () => advListeners.delete(l);
    },
    () => advRead()[cat] === true,
    () => false,
  );

/** The rarely needed settings of a category in one folded card (sub-grouped by the Groups inside). */
export function Advanced({ cat, children }: { cat: string; children: ReactNode }) {
  const open = useAdvancedOpen(cat);
  const id = useId();
  return (
    <section className="sx-adv" data-advanced={cat} data-open={open} aria-label="Advanced settings">
      <button type="button" className="sx-adv-head" aria-expanded={open} aria-controls={id} onClick={() => setAdvancedOpen(cat, !open)}>
        <ChevronRight aria-hidden />
        <span>Advanced</span>
        <small>{open ? "Hide" : "Less common settings"}</small>
      </button>
      <div id={id} className="sx-adv-body" hidden={!open}>
        {children}
      </div>
    </section>
  );
}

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
  const infoId = useId();
  const ctx = useContext(SxContext);
  const [info, setInfo] = useState(false);
  const helpText = help === undefined ? meta.help : help;
  const st = ROW_STATE[id];
  const changed = !!ctx && !!st && ctx.changed.has(id);
  const name = label ?? meta.label;
  const server = id.startsWith("work-") || id === "tasks-default-time";
  return (
    <div className={cx("sx-row", stack && "stack", changed && "changed", className)} data-row-id={id} data-changed={changed ? "true" : undefined}>
      <div className="sx-text">
        <div className="sx-label-line">
          <div className="sx-label" id={labelId}>
            {changed && <i className="sx-dot" aria-hidden />}
            {name}
          </div>
          <button type="button" className="sx-info-btn" aria-label={`About ${name}`} aria-expanded={info} aria-controls={infoId} onClick={() => setInfo((v) => !v)}>
            <Info aria-hidden />
          </button>
          {changed && ctx && (
            <button type="button" className="sx-reset-link" aria-label={`Reset ${name} to its default`} onClick={() => ctx.reset(id)}>
              Reset
            </button>
          )}
        </div>
        {helpText ? <div className="sx-help">{helpText}</div> : null}
        {info && (
          <dl id={infoId} className="sx-info">
            <dt>Stored</dt>
            <dd>{server ? "On the server, in your workspace" : "In this browser only"}</dd>
            {st && (
              <>
                <dt>Default</dt>
                <dd>{st.def}</dd>
                {ctx && (
                  <>
                    <dt>Now</dt>
                    <dd>{st.value(ctx.snap)}</dd>
                  </>
                )}
              </>
            )}
          </dl>
        )}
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
