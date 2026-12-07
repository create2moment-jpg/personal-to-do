import { useState } from "react";
import { describeRepeat, parseRepeat, type Repeat, toRule, WEEKDAY_SHORT } from "../lib/repeat";
import { cx } from "../lib/util";

type Preset = "none" | "daily" | "weekdays" | "weekly" | "biweekly" | "monthly" | "custom";

function presetOf(r: Repeat | null): Preset {
  if (!r) return "none";
  if (r.freq === "daily" && r.interval === 1) return "daily";
  if (r.freq === "monthly" && r.interval === 1 && !r.monthDay) return "monthly"; // "on the 15th" is a custom rule
  if (r.freq === "weekly" && r.interval === 1 && r.days.join() === "0,1,2,3,4") return "weekdays";
  if (r.freq === "weekly" && r.days.length <= 1 && r.interval === 1) return "weekly";
  if (r.freq === "weekly" && r.days.length <= 1 && r.interval === 2) return "biweekly";
  return "custom";
}

/** Repeat picker for a task. `anchorDay` (0 = Mon) is the day weekly repeats start from. */
export function RepeatPicker({ value, anchorDay, onChange }: { value: string | null; anchorDay: number | null; onChange: (rule: string | null) => void }) {
  const current = parseRepeat(value);
  const [preset, setPreset] = useState<Preset>(presetOf(current));
  const [custom, setCustom] = useState<Repeat>(current ?? { freq: "weekly", interval: 1, days: anchorDay !== null ? [anchorDay] : [] });

  const [dayDraft, setDayDraft] = useState(() => (current?.monthDay ? String(current.monthDay) : ""));
  const dayBad = dayDraft !== "" && !(Number.isInteger(Number(dayDraft)) && Number(dayDraft) >= 1 && Number(dayDraft) <= 31);

  const pick = (p: Preset) => {
    setPreset(p);
    const day = anchorDay !== null ? [anchorDay] : [];
    const rules: Record<Exclude<Preset, "custom">, Repeat | null> = {
      none: null,
      daily: { freq: "daily", interval: 1, days: [] },
      weekdays: { freq: "weekly", interval: 1, days: [0, 1, 2, 3, 4] },
      weekly: { freq: "weekly", interval: 1, days: day },
      biweekly: { freq: "weekly", interval: 2, days: day },
      monthly: { freq: "monthly", interval: 1, days: [] },
    };
    const keep = current?.fromCompletion ? { fromCompletion: true } : {};
    const base = p === "custom" ? custom : rules[p];
    onChange(toRule(base && { ...base, ...keep }));
  };
  const setFrom = (on: boolean) => {
    if (current) onChange(toRule({ ...current, fromCompletion: on }));
  };
  const setC = (next: Repeat) => {
    setCustom(next);
    onChange(toRule({ ...next, ...(current?.fromCompletion ? { fromCompletion: true } : {}) }));
  };

  return (
    <div className="repeat-picker">
      <select className="select" value={preset} onChange={(e) => pick(e.target.value as Preset)} aria-label="Repeats">
        <option value="none">Doesn’t repeat</option>
        <option value="daily">Every day</option>
        <option value="weekdays">Every weekday</option>
        <option value="weekly">Every week{anchorDay !== null ? ` on ${WEEKDAY_SHORT[anchorDay]}` : ""}</option>
        <option value="biweekly">Every 2 weeks</option>
        <option value="monthly">Every month</option>
        <option value="custom">Custom…</option>
      </select>
      {preset === "custom" && (
        <div className="repeat-custom">
          <label className="inline-field">
            Every
            <input className="input" type="number" min={1} max={52} value={custom.interval} aria-label="Repeat every" onChange={(e) => setC({ ...custom, interval: Math.max(1, Number(e.target.value) || 1) })} />
            <select className="select" value={custom.freq} aria-label="Repeat unit" onChange={(e) => (e.target.value !== "monthly" && setDayDraft(""), setC({ ...custom, freq: e.target.value as Repeat["freq"], days: e.target.value === "weekly" ? custom.days : [], monthDay: e.target.value === "monthly" ? custom.monthDay : undefined }))}>
              <option value="daily">day(s)</option>
              <option value="weekly">week(s)</option>
              <option value="monthly">month(s)</option>
            </select>
          </label>
          {custom.freq === "monthly" && (
            <label className="inline-field">
              On day
              <input
                className="input"
                type="number"
                min={1}
                max={31}
                placeholder="any"
                value={dayDraft}
                aria-label="Day of the month"
                aria-invalid={dayBad || undefined}
                title="Day of the month (29-31 fall on the last day of shorter months). Empty: the same date each month."
                onChange={(e) => {
                  const raw = e.target.value;
                  setDayDraft(raw);
                  const n = Number(raw);
                  // 0, 32, 1.5 are not days: say so (below) and keep the last good day instead of silently dropping it
                  if (raw === "") setC({ ...custom, monthDay: undefined });
                  else if (Number.isInteger(n) && n >= 1 && n <= 31) setC({ ...custom, monthDay: n });
                }}
              />
              {dayBad && (
                <span role="alert" className="field-error">
                  Day 1–31
                </span>
              )}
            </label>
          )}
          {custom.freq === "weekly" && (
            <div className="weekday-picker" role="group" aria-label="Repeat on">
              {WEEKDAY_SHORT.map((d, i) => (
                <button type="button" key={d} aria-pressed={custom.days.includes(i)} className={cx(custom.days.includes(i) && "on")} onClick={() => setC({ ...custom, days: custom.days.includes(i) ? custom.days.filter((x) => x !== i) : [...custom.days, i] })}>
                  {d.slice(0, 2)}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
      {value && (
        <label className="check-label">
          <input type="checkbox" checked={!!current?.fromCompletion} onChange={(e) => setFrom(e.target.checked)} /> Repeat from completion
        </label>
      )}
      {value && <span className="faint repeat-help">{describeRepeat(value)} · completing it creates the next one</span>}
    </div>
  );
}
