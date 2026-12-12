import { Check } from "lucide-react";
import { LANE_LABEL, LANES } from "../../lib/weekModel";
import type { WeekPrefs } from "../../lib/weekPrefs";
import { cx } from "../../lib/util";

/** A small mock of the app drawn with the live theme tokens, so a change to theme, accent, font, corners or density shows at once. */
export function AppearancePreview() {
  const rows: [string, string, string, boolean][] = [
    ["Draft the design notes for evals", "P1", "45m", false],
    ["Review pull request for retrieval", "P2", "30m", false],
    ["Send the weekly status email", "", "15m", true],
  ];
  return (
    <div className="sx-hero sx-pv-app" role="img" aria-label="Preview of the current theme, accent colour and font">
      <div className="pv-side" aria-hidden>
        <span className="pv-logo" />
        {["Today", "Week", "Backlog", "Notes", "Boards"].map((n, i) => (
          <span key={n} className={cx("pv-nav", i === 1 && "on")}>
            {n}
          </span>
        ))}
      </div>
      <div className="pv-main" aria-hidden>
        <div className="pv-head">
          <b>Week</b>
          <span className="pv-chip accent">3 in progress</span>
          <span className="pv-chip">12 planned</span>
          <span className="pv-btn">Add task</span>
        </div>
        <div className="pv-cards">
          {rows.map(([t, p, e, done]) => (
            <div key={t} className={cx("pv-card", done && "done")}>
              <span className={cx("pv-check", done && "on")}>{done && <Check size={10} strokeWidth={3} />}</span>
              <span className="pv-text">{t}</span>
              {p && <span className="pv-chip p">{p}</span>}
              <span className="pv-chip">{e}</span>
            </div>
          ))}
        </div>
        <p className="pv-sample">The quick brown fox jumps over the lazy dog. 0123456789</p>
      </div>
    </div>
  );
}

/** A small mock of the Week view that follows the layout, weekend, row and tray choices. */
export function WeekPreview({ prefs }: { prefs: WeekPrefs }) {
  const lanes = prefs.layout === "lanes";
  const weekend = prefs.weekend === "hide" ? 0 : 2;
  const folded = prefs.weekend === "fold" || prefs.weekend === "auto";
  const days = ["Mon", "Tue", "Wed", "Thu", "Fri", ...(weekend ? ["Sat", "Sun"] : [])];
  const cols = days.map((d) => (d === "Sat" || d === "Sun" ? (folded ? "0.35fr" : "0.8fr") : "1fr")).join(" ");
  const fill = [3, 2, 4, 1, 2, 1, 0];
  const rowTemplate = LANES.map((l) => (l === "done" && prefs.doneRowFolded ? "0.35fr" : `${prefs.laneRows[l]}fr`)).join(" ");
  return (
    <div className="sx-hero sx-pv-week" role="img" aria-label={`Preview of the Week view: ${lanes ? "Lanes" : "Cards"} layout, ${weekend ? "seven days" : "Monday to Friday"}`}>
      {lanes ? (
        <div className="pw-lanes" aria-hidden>
          <div className="pw-grid" style={{ gridTemplateColumns: `3.4rem ${cols}` }}>
            <span />
            {days.map((d) => (
              <b key={d} className="pw-dayhead">
                {d}
              </b>
            ))}
          </div>
          <div className="pw-grid pw-rows" style={{ gridTemplateColumns: `3.4rem ${cols}`, gridTemplateRows: rowTemplate }}>
            {LANES.flatMap((l, li) => [
              <b key={`h${l}`} className="pw-rowhead">
                {LANE_LABEL[l]}
              </b>,
              ...days.map((d, di) => (
                <span key={`${l}${d}`} className={cx("pw-cell", `l-${l}`)}>
                  {!(l === "done" && prefs.doneRowFolded) && Array.from({ length: Math.min(3, Math.max(0, (fill[(di + li * 2) % 7] ?? 0) - (l === "done" ? 1 : 0))) }).map((_, i) => <i key={i} className={cx("pw-card", `l-${l}`)} />)}
                </span>
              )),
            ])}
          </div>
          {prefs.trayOpen ? (
            <div className="pw-tray">
              <b>Unscheduled</b>
              {Array.from({ length: Math.max(4, Math.round(prefs.trayRem)) }).map((_, i) => (
                <i key={i} className="pw-chip" style={{ width: `${3 + ((i * 7) % 5)}rem` }} />
              ))}
            </div>
          ) : (
            <div className="pw-tray collapsed">
              <b>Unscheduled</b>
            </div>
          )}
        </div>
      ) : (
        <div className="pw-cards" aria-hidden>
          <div className="pw-cols" style={{ gridTemplateColumns: cols }}>
            {days.map((d, di) => (
              <span key={d} className="pw-col">
                <b>{d}</b>
                {Array.from({ length: Math.min(4, fill[di] ?? 0) }).map((_, i) => (
                  <i key={i} className={cx("pw-card", i === 0 && "l-active")} />
                ))}
              </span>
            ))}
          </div>
          <div className="pw-panel">
            <b>Topics</b>
            <i />
            <i />
            <i />
          </div>
        </div>
      )}
    </div>
  );
}
