import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, ChevronUp, Eye, EyeOff, HardDrive, Monitor, Moon, Sun } from "lucide-react";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { AiSettings } from "../../components/AiSettings";
import { BackupCopy, SyncedWarnings } from "../../components/BackupCopy";
import { BackupSettings } from "../../components/BackupSettings";
import { BoardVersionSpace } from "../../components/BoardVersionSpace";
import { FreeSpace } from "../../components/FreeSpace";
import { DurationInput } from "../../components/DurationPicker";
import { ExportAll } from "../../components/ExportAll";
import { ShortcutSettings } from "../../components/ShortcutSettings";
import { keyHint, keyLabel, useKeymap } from "../../lib/keymap";
import { LayoutsPane } from "./LayoutsPane";
import { UpdateSettings, useRunningVersion } from "../../components/UpdateSettings";
import { GadgetSettings } from "../../components/GadgetSettings";
import { LockSettings } from "../../components/Lock";
import { Keys } from "../../components/primitives";
import { ReminderSettings } from "../../components/Reminders";
import { Advanced, Group, Row, Segmented, Select, Stepper, Switch } from "../../components/settings/controls";
import { setMisc, useMiscPrefs } from "../../lib/miscPrefs";
import { AppearancePreview, WeekPreview } from "./previews";
import { ThemePicker } from "../../components/ThemePicker";
import { api } from "../../lib/api";
import { moveNavItem, resolveNav, setNavPrefs, toggleNavHidden, useNavPrefs, DEFAULT_NAV_PREFS, loadNavPrefs } from "../../lib/navPrefs";
import { useHealth, useSettings } from "../../lib/queries";
import { VoiceRows } from "./VoiceRows";
import { HOLD_KEYS } from "../../lib/speaking";
import { buildSettingsFile, parseSettingsFile, applySettingsWrites } from "../../lib/settingsIO";
import type { CategoryId } from "../../lib/settingsRegistry";
import { setSidebarPinned, isSidebarPinned } from "../../lib/sidebarState";
import { openShare } from "../../lib/shareView";
import { ACCENTS, type Accent, type Appearance, DEFAULTS, displayBasePx, FONT_SIZE_RANGE, FONTS, loadAppearance, setAppearance, START_VIEWS, useAppearance } from "../../lib/theme";
import type { WorkspaceSettings } from "../../lib/types";
import { useUi } from "../../lib/ui-store";
import { cx, formatMinutes, setWorkspaceTimeZone } from "../../lib/util";
import { DEFAULT_PREFS as WEEK_DEFAULTS, SEGMENTS, setFocusMode, useFocusMode, useWeekPrefs, type WeekPrefs } from "../../lib/weekPrefs";
import { DEFAULT_ROWS } from "../../lib/weekModel";
import { DEFAULT_ZOOM, setZoom, useZoom, ZOOM_STEPS } from "../../lib/zoom";
import { tryUndo } from "../../lib/tryUndo";

/** A reused section (reminders, lock, backup ...) with its row id, so search can scroll to it and flash it. */
export function Block({ id, children }: { id: string; children: ReactNode }) {
  return (
    <div className="sx-block" data-row-id={id}>
      {children}
    </div>
  );
}

/** "Reset this section to defaults", with an Undo toast. `reset` does the work and returns the function that undoes it. */
function ResetGroup({ reset }: { reset: () => () => void }) {
  return (
    <Group footer="Puts every setting on this page back to its default. Undo is offered right after.">
      <div className="sx-row">
        <div className="sx-text">
          <div className="sx-label">Reset this section</div>
        </div>
        <div className="sx-control">
          <button
            type="button"
            className="sx-btn danger reset-section"
            onClick={() => {
              const undo = reset();
              toast("Section reset to defaults", { action: { label: "Undo", onClick: undo } });
            }}
          >
            Reset this section to defaults
          </button>
        </div>
      </div>
    </Group>
  );
}

/** Reset some Appearance fields; undo puts the old values back. */
function resetFields(fields: (keyof Appearance)[], extra?: () => () => void): () => () => void {
  return () => {
    const prev = loadAppearance();
    const patch: Record<string, unknown> = {};
    const back: Record<string, unknown> = {};
    for (const f of fields) {
      patch[f] = DEFAULTS[f];
      back[f] = prev[f];
    }
    setAppearance({ ...prev, ...patch });
    const undoExtra = extra?.();
    return () => {
      setAppearance({ ...loadAppearance(), ...back });
      undoExtra?.();
    };
  };
}

/* ------------------------------------------------------------------ General */

export function downloadJson(name: string, data: unknown) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(data, null, 2)], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function importSettingsFile(f: File | undefined) {
  if (!f) return;
  const parsed = parseSettingsFile(await f.text());
  if (!parsed.ok) return void toast.error(parsed.error);
  if (!applySettingsWrites(parsed.writes)) return void toast.error("This browser would not save the settings.");
  toast.success(`Settings imported (${parsed.sections.join(", ") || "preferences"}). Reloading…`);
  setTimeout(() => window.location.reload(), 700);
}

export const exportSettings = () => downloadJson(`ppos-settings-${new Date().toISOString().slice(0, 10)}.json`, buildSettingsFile());

export function GeneralPane() {
  const [a, set] = useAppearance();
  const file = useRef<HTMLInputElement>(null);
  const onImport = importSettingsFile;
  return (
    <>
      <Group title="Startup">
        <Row id="start-view">
          <Select label="Open at launch" value={a.startView} options={START_VIEWS.map((n) => [n.id, n.label] as const)} onChange={(v) => set({ startView: v })} />
        </Row>
        <Row id="language">
          <span className="chip">English</span>
        </Row>
      </Group>
      <Group title="Transfer" footer="The file holds preferences only: theme, layout, sidebar, Week view, gadgets and reminders for this browser. It is checked before anything is applied.">
        <Row id="settings-io">
          <button type="button" className="sx-btn" onClick={exportSettings}>
            Export settings
          </button>
          <button type="button" className="sx-btn" onClick={() => file.current?.click()}>
            Import settings…
          </button>
          <input ref={file} type="file" accept="application/json,.json" hidden aria-label="Import settings file" onChange={(e) => { void onImport(e.target.files?.[0]); e.target.value = ""; }} />
        </Row>
      </Group>
      <ResetGroup reset={resetFields(["startView"])} />
    </>
  );
}

/* --------------------------------------------------------------- Appearance */

export function AppearancePane() {
  const [a, set] = useAppearance();
  const [zoom, setZoomValue] = useZoom();
  const festive = a.season === "winter-festive" || a.season === "auto";
  const autoPx = displayBasePx(a.display, window.innerWidth);
  return (
    <>
      <AppearancePreview />
      <Group title="Colour">
        <Row id="theme">
          <div className="segmented" role="group" aria-label="Theme">
            {(
              [
                ["system", "System", Monitor],
                ["light", "Light", Sun],
                ["dark", "Dark", Moon],
              ] as const
            ).map(([v, label, Icon]) => (
              <button key={v} type="button" aria-pressed={a.theme === v} onClick={() => set({ theme: v })}>
                <Icon /> {label}
              </button>
            ))}
          </div>
        </Row>
        <Row id="accent" help={`${ACCENTS[a.accent].label}${a.accent === "custom" ? ` (${a.customAccent}, adjusted so text on it stays readable)` : ""}`}>
          <div className="sx-swatches" role="group" aria-label="Accent colour">
            {(Object.keys(ACCENTS) as Accent[])
              .filter((x) => x !== "custom")
              .map((x) => (
                <button key={x} type="button" className="swatch" style={{ background: ACCENTS[x].swatch, display: "grid", placeItems: "center", color: "#fff" }} aria-pressed={a.accent === x} aria-label={ACCENTS[x].label} title={ACCENTS[x].label} onClick={() => set({ accent: x })}>
                  {a.accent === x && <Check size={12} strokeWidth={3} />}
                </button>
              ))}
            <span className="sx-custom">
              <button type="button" className="swatch" aria-pressed={a.accent === "custom"} aria-label="Custom colour" title="Custom colour" style={a.accent === "custom" ? { background: a.customAccent } : undefined} tabIndex={-1} />
              <input type="color" aria-label="Pick a custom accent colour" value={a.customAccent} onClick={() => set({ accent: "custom" })} onChange={(e) => set({ accent: "custom", customAccent: e.target.value })} />
            </span>
          </div>
        </Row>
        <Row id="palette" stack>
          <ThemePicker />
        </Row>
      </Group>

      <Group title="Text and layout">
        <Row id="display">
          <Segmented label="Display size" value={a.display} options={[["auto", "Auto"], ["compact", "S"], ["comfortable", "M"], ["large", "L"], ["xl", "XL"]] as const} onChange={(v) => set({ display: v })} />
        </Row>
        <Row id="font">
          <div className="segmented" role="group" aria-label="Font">
            {(Object.keys(FONTS) as (keyof typeof FONTS)[]).map((f) => (
              <button key={f} type="button" aria-pressed={a.font === f} style={{ fontFamily: FONTS[f].stack }} onClick={() => set({ font: f })}>
                {FONTS[f].label}
              </button>
            ))}
          </div>
        </Row>
        <Row id="density">
          <Segmented label="Density" value={a.density} options={[["comfortable", "Comfortable"], ["compact", "Compact"]] as const} onChange={(v) => set({ density: v })} />
        </Row>
      </Group>
      <Advanced cat="appearance">
        <Group title="Zoom and size">
        <Row
          id="zoom"
          label="App zoom"
          help={
            <>
              Scales text and layout, remembered on this device only. Shortcuts: <Keys combo={keyLabel("app.zoom-in") || "none"} /> bigger, <Keys combo={keyLabel("app.zoom-out") || "none"} /> smaller, <Keys combo={keyLabel("app.zoom-reset") || "none"} /> reset.
            </>
          }
        >
          <span className="zoom-current" aria-live="polite">{zoom}%</span>
          <Segmented label="App zoom" value={zoom} options={ZOOM_STEPS.map((z) => [z, `${z}%`] as const)} onChange={setZoomValue} />
        </Row>
        <Row id="font-size" help={a.fontSize ? "Overrides Display size." : `Following Display size (${autoPx} px). Overrides it when you change it here.`}>
          <Stepper label="Base font size" value={a.fontSize || autoPx} min={FONT_SIZE_RANGE.min} max={FONT_SIZE_RANGE.max} format={(v) => `${v} px`} onChange={(v) => set({ fontSize: v })} />
          <button type="button" className="sx-btn link" disabled={!a.fontSize} onClick={() => set({ fontSize: 0 })}>
            Auto
          </button>
        </Row>
        </Group>
      <Group title="Shape and motion">
        <Row id="radius">
          <Segmented label="Corner roundness" value={a.radius} options={[["sharp", "Sharp"], ["default", "Default"], ["round", "Round"]] as const} onChange={(v) => set({ radius: v })} />
        </Row>
        <Row id="motion">
          <Segmented label="Motion" value={a.motion} options={[["system", "System"], ["reduced", "Reduced"], ["full", "Full"]] as const} onChange={(v) => set({ motion: v })} />
        </Row>
        <Row id="translucent" className="switch-row">
          {(l) => <Switch checked={a.translucent} labelledBy={l} onChange={(v) => set({ translucent: v })} />}
        </Row>
        <Row id="celebrations">
          <Segmented label="Celebrations" value={a.celebrations} options={[["on", "🎉 On"], ["subtle", "Subtle"], ["off", "Off"]] as const} onChange={(v) => set({ celebrations: v })} />
        </Row>
      </Group>

      <Group title="Seasonal" footer={festive ? undefined : "The celebration is used by the festive theme."}>
        <Row id="hemisphere">
          <Segmented label="Hemisphere" value={a.hemisphere} options={[["auto", "Auto"], ["north", "Northern"], ["south", "Southern"]] as const} onChange={(v) => set({ hemisphere: v })} />
        </Row>
        <Row id="decor">
          <Segmented label="Decoration level" value={a.decor} options={[["off", "Off"], ["subtle", "Subtle"], ["full", "Full"]] as const} onChange={(v) => set({ decor: v })} />
        </Row>
        <Row id="snow-front">
          <Segmented label="Snow in front of content" value={a.snowFront} options={[[true, "On"], [false, "Off"]] as const} onChange={(v) => set({ snowFront: v })} />
        </Row>
        <Row id="burst">
          <Segmented label="Seasonal celebration" value={a.burst} options={[[true, "On"], [false, "Off"]] as const} onChange={(v) => set({ burst: v })} />
        </Row>
      </Group>

      </Advanced>
      <ResetGroup
        reset={resetFields(
          ["theme", "accent", "customAccent", "dark", "light", "season", "hemisphere", "decor", "snowFront", "burst", "display", "celebrations", "density", "font", "fontSize", "radius", "motion", "translucent"],
          () => {
            const prev = zoom;
            setZoom(DEFAULT_ZOOM);
            return () => setZoom(prev);
          },
        )}
      />
    </>
  );
}

/* -------------------------------------------------------- Sidebar & Panels */

export function SidebarPane() {
  const [a, set] = useAppearance();
  const [prefs] = useNavPrefs();
  const groups = resolveNav(prefs, true);
  return (
    <>
      <Group title="Sidebar" footer="Show on hover: the page uses the full width. Move the pointer to the left edge (or press Tab) to slide the sidebar in; Esc hides it and [ pins it open. On touch screens a small button opens it.">
        <Row id="sidebar-mode">
          <Segmented label="Sidebar" value={a.sidebar} options={[["always", "Always shown"], ["hover", "Show on hover"], ["icons", "Icons only"]] as const} onChange={(v) => set({ sidebar: v })} />
        </Row>
        <Row id="nav-counts" className="switch-row">
          {(l) => <Switch checked={a.navCounts} labelledBy={l} onChange={(v) => set({ navCounts: v })} />}
        </Row>
      </Group>
      <Group title="Right dock" footer="Choose which gadgets the dock shows under Gadgets. Week focus mode (\) still hides everything for the widest page.">
        <Row id="dock-mode">
          <Segmented label="Right dock" value={a.dock} options={[["shown", "Always shown"], ["hover", "Show on hover"], ["hidden", "Hidden"]] as const} onChange={(v) => set({ dock: v })} />
        </Row>
      </Group>
      <Advanced cat="sidebar">
        <Group title="Size">
        <Row id="sidebar-width" help={a.sidebar === "icons" ? "Not used by the icon rail." : undefined}>
          <Segmented label="Sidebar width" value={a.sidebarWidth} options={[["narrow", "Narrow"], ["default", "Default"], ["wide", "Wide"]] as const} onChange={(v) => set({ sidebarWidth: v })} />
        </Row>
        </Group>
      <section className="sx-group" data-row-id="nav-items" aria-label="Navigation items">
        <h2 className="sx-group-title">Navigation items</h2>
        <div className="sx-list">
          {groups.map((g) => (
            <div key={g.label} className="sx-nav-group" role="group" aria-label={g.label}>
              <div className="sx-nav-title">{g.label}</div>
              {g.items.map((n, i) => {
                const hidden = prefs.hidden.includes(n.id);
                const Icon = n.icon;
                return (
                  <div key={n.id} className={cx("sx-nav-item", hidden && "off")} data-nav-item={n.id}>
                    <Icon className="ic" aria-hidden />
                    <span className="name">{n.label}</span>
                    <button type="button" className="mv" aria-label={`Move ${n.label} up`} disabled={i === 0} onClick={() => setNavPrefs(moveNavItem(prefs, n.id, -1))}>
                      <ChevronUp />
                    </button>
                    <button type="button" className="mv" aria-label={`Move ${n.label} down`} disabled={i === g.items.length - 1} onClick={() => setNavPrefs(moveNavItem(prefs, n.id, 1))}>
                      <ChevronDown />
                    </button>
                    <button type="button" className="mv" role="switch" aria-checked={!hidden} aria-label={`Show ${n.label} in the sidebar`} title={hidden ? "Hidden: click to show" : "Shown: click to hide"} onClick={() => setNavPrefs(toggleNavHidden(prefs, n.id))}>
                      {hidden ? <EyeOff /> : <Eye />}
                    </button>
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <p className="sx-foot">Hidden items stay reachable from the command menu (⌘K) and the "go to" shortcuts. Settings always stays in the sidebar.</p>
      </section>
      </Advanced>
      <ResetGroup
        reset={resetFields(["sidebar", "sidebarWidth", "dock", "navCounts"], () => {
          const prevNav = loadNavPrefs();
          const prevPin = isSidebarPinned();
          setNavPrefs(DEFAULT_NAV_PREFS);
          setSidebarPinned(false);
          return () => {
            setNavPrefs(prevNav);
            setSidebarPinned(prevPin);
          };
        })}
      />
    </>
  );
}

/* ---------------------------------------------------------------- Week view */

const SEGMENT_LABELS: Record<(typeof SEGMENTS)[number], string> = { new: "New", sprint: "Sprint", in_progress: "In progress", blocked: "Blocked", done: "Done" };

export function WeekPane() {
  const [p, update] = useWeekPrefs();
  const focus = useFocusMode();
  return (
    <>
      <WeekPreview prefs={p} />
      <Group title="Layout and days">
        <Row id="week-layout">
          <Segmented label="Layout" value={p.layout} options={[["lanes", "Lanes"], ["cards", "Cards"]] as const} onChange={(v) => update({ layout: v })} />
        </Row>
        <Row id="week-weekend">
          <Segmented label="Weekend" value={p.weekend} options={[["auto", "Auto"], ["show", "Show"], ["fold", "Fold"], ["hide", "Hide"]] as const} onChange={(v) => update({ weekend: v })} />
        </Row>
        <Row id="week-density">
          <Segmented label="Density" value={p.density} options={[["comfortable", "Comfortable"], ["compact", "Compact"]] as const} onChange={(v) => update({ density: v })} />
        </Row>
        <Row id="week-bullets" className="switch-row">
          {(l) => <Switch checked={p.bullets} labelledBy={l} onChange={(v) => update({ bullets: v })} />}
        </Row>
        <Row id="week-hide-done" className="switch-row">
          {(l) => <Switch checked={p.hideDone} labelledBy={l} onChange={(v) => update({ hideDone: v })} />}
        </Row>
      </Group>
      <Advanced cat="week">
        <Group title="Lanes layout">
          <Row id="week-rows">
            <span className="faint">{p.laneRows.active} : {p.laneRows.planned} : {p.laneRows.done}{p.doneRowFolded ? " · Done folded" : ""}</span>
            <button type="button" className="sx-btn" onClick={() => update({ laneRows: DEFAULT_ROWS, doneRowFolded: false })}>
              Reset rows
            </button>
          </Row>
          <Row id="week-tray">
            <Segmented label="Tray" value={p.trayOpen} options={[[true, "Open"], [false, "Collapsed"]] as const} onChange={(v) => update({ trayOpen: v })} />
            <Stepper label="Tray height" value={p.trayRem} min={3} max={40} step={1} format={(v) => `${v} rem`} onChange={(v) => update({ trayRem: v })} />
          </Row>
        </Group>
        <Group title="Cards layout">
          <Row id="week-panel" className="switch-row">
            {(l) => <Switch checked={p.panelCollapsed} labelledBy={l} onChange={(v) => update({ panelCollapsed: v })} />}
          </Row>
          <Row id="week-segment">
            <Select label="Default topic list" value={p.segment} options={SEGMENTS.map((s) => [s, SEGMENT_LABELS[s]] as const)} onChange={(v) => update({ segment: v })} />
          </Row>
        </Group>
        <Group title="Focus">
          <Row id="week-focus" className="switch-row">
            {(l) => <Switch checked={focus} labelledBy={l} onChange={setFocusMode} />}
          </Row>
        </Group>
      </Advanced>
      <ResetGroup
        reset={() => {
          const keys = ["density", "weekend", "hideDone", "panelCollapsed", "segment", "layout", "laneRows", "doneRowFolded", "trayOpen", "trayRem", "dayWeights", "gridRem", "panelHidden", "segmentsOff", "segmentColumns", "bullets"] as const;
          const prev = Object.fromEntries(keys.map((k) => [k, p[k]])) as Partial<WeekPrefs>;
          const prevFocus = focus;
          update(Object.fromEntries(keys.map((k) => [k, WEEK_DEFAULTS[k]])) as Partial<WeekPrefs>);
          setFocusMode(false);
          return () => {
            update(prev);
            setFocusMode(prevFocus);
          };
        }}
      />
    </>
  );
}

/* ------------------------------------------------- Today, Tasks, Notes, Boards */

export function TodayPane() {
  const m = useMiscPrefs();
  return (
    <>
      <Group title="Today" footer="Most of what Today shows follows your working hours (Work & Calendar) and your reminders (Notifications).">
        <Row id="today-getting-started" className="switch-row">
          {(l) => <Switch checked={m.gettingStarted} labelledBy={l} onChange={(v) => setMisc({ gettingStarted: v })} />}
        </Row>
      </Group>
    </>
  );
}

const SYNTAX: [string, string][] = [
  ["#tag", "tag"],
  ["!1 … !4", "priority (1 = highest)"],
  ["~45m   ~1h30m", "estimate"],
  ["@today   @fri   @dec 15   @mon 14:00", "schedule on a day (and time)"],
  ["due:fri   due:dec 20", "due date"],
  ["every mon   every weekday", "repeat"],
  ["+project", "file under a project"],
  ["idea:   note:   call:   meeting:", "send it to ideas, notes, calls or meetings instead"],
];

function saveServer(qc: ReturnType<typeof useQueryClient>, changes: Partial<WorkspaceSettings>) {
  void api
    .updateSettings(changes)
    .then((u) => {
      qc.setQueryData(["settings"], u);
      void qc.invalidateQueries();
      toast.success("Settings saved");
    })
    .catch((e: Error) => toast.error(e.message));
}

const ESTIMATE_CHOICES = [0, 15, 30, 45, 60, 90] as const;

/** None, 15, 30, 45, 60, 90 or a custom number of minutes. */
function EstimateDefault() {
  const { data: s } = useSettings();
  const qc = useQueryClient();
  const [custom, setCustom] = useState(false);
  if (!s) return <span className="faint">Loading…</span>;
  const v = s.default_estimate_minutes ?? 30;
  const isCustom = custom || !(ESTIMATE_CHOICES as readonly number[]).includes(v);
  return (
    <div className="sx-inline">
      <select className="select" aria-label="Default estimate for new tasks" value={isCustom ? "custom" : String(v)} onChange={(e) => (e.target.value === "custom" ? setCustom(true) : (setCustom(false), saveServer(qc, { default_estimate_minutes: Number(e.target.value) })))}>
        {ESTIMATE_CHOICES.map((m) => (
          <option key={m} value={m}>
            {m === 0 ? "None" : formatMinutes(m)}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {isCustom && (
        <div style={{ width: "7rem" }}>
          <DurationInput label="Custom default estimate" placeholder="e.g. 20, 1h10" value={v || null} onSave={(m) => saveServer(qc, { default_estimate_minutes: m ?? 0 })} />
        </div>
      )}
    </div>
  );
}

/** The one-off: the default estimate for every open task that has none, confirmed first, with Undo. */
function GiveEstimate() {
  const qc = useQueryClient();
  const { data: s } = useSettings();
  const { data } = useQuery({ queryKey: ["tasks", "without-estimate"], queryFn: api.withoutEstimate });
  const [confirm, setConfirm] = useState(false);
  const n = data?.count ?? 0;
  const minutes = s?.default_estimate_minutes ?? 0;
  useEffect(() => {
    if (!confirm) return;
    const t = setTimeout(() => setConfirm(false), 5000);
    return () => clearTimeout(t);
  }, [confirm]);
  return (
    <button
      type="button"
      className={cx("sx-btn", confirm && "danger")}
      disabled={!minutes || n === 0}
      onClick={() => {
        if (!confirm) return setConfirm(true);
        setConfirm(false);
        api
          .giveDefaultEstimate()
          .then((r) => {
            void qc.invalidateQueries();
            toast.success(`Gave ${formatMinutes(r.minutes)} to ${r.ids.length} task${r.ids.length === 1 ? "" : "s"}`, {
              duration: 10000,
              action: {
                label: "Undo",
                onClick: () => tryUndo(() => api
                    .undoDefaultEstimate(r.minutes, r.items)
                    .then((u) => {
                      void qc.invalidateQueries();
                      toast(u.restored === r.ids.length ? `Took the estimate off ${u.restored} task${u.restored === 1 ? "" : "s"}` : `Took the estimate off ${u.restored} of ${r.ids.length} tasks; the others changed since`);
                    })),
              },
            });
          })
          .catch((e: Error) => toast.error(e.message));
      }}
    >
      {confirm ? `Click again: give ${formatMinutes(minutes)} to ${n}` : minutes ? `Give ${formatMinutes(minutes)} to the ${n} open task${n === 1 ? "" : "s"} without an estimate` : "Set a default estimate first"}
    </button>
  );
}

export function TasksPane() {
  const { data: s } = useSettings();
  const qc = useQueryClient();
  return (
    <>
      <Group title="New tasks">
        <Row id="tasks-default-time">
          <div style={{ width: "8rem" }}>
            {s ? (
              <DurationInput
                label="Time counted for a task without an estimate"
                placeholder="0 = don't count"
                value={s.default_task_minutes || null}
                onSave={(m) => {
                  void api
                    .updateSettings({ default_task_minutes: m ?? 0 })
                    .then((u) => {
                      qc.setQueryData(["settings"], u);
                      void qc.invalidateQueries();
                      toast.success("Settings saved");
                    })
                    .catch((e: Error) => toast.error(e.message));
                }}
              />
            ) : (
              <span className="faint">Loading…</span>
            )}
          </div>
        </Row>
        <Row id="tasks-default-estimate" help="A task you add in the app starts with this estimate. Type ~45m in a quick add to override it.">
          <EstimateDefault />
        </Row>
        <Row id="tasks-estimate-step">
          {s ? <Segmented label="Estimate step" value={s.estimate_step_minutes} options={[[5, "5 min"], [10, "10 min"], [15, "15 min"], [30, "30 min"]] as const} onChange={(v) => saveServer(qc, { estimate_step_minutes: v })} /> : null}
        </Row>
        <Row id="tasks-give-estimate">
          <GiveEstimate />
        </Row>
      </Group>
      <Group title="Quick-add language" footer={`Works in quick capture${keyHint("app.capture")} and in every “Add” row. Put the words anywhere in the line.`}>
        <Row id="tasks-quick-add" stack>
          <dl className="sx-syntax">
            {SYNTAX.map(([k, v]) => (
              <div key={k}>
                <dt>
                  <code>{k}</code>
                </dt>
                <dd>{v}</dd>
              </div>
            ))}
          </dl>
        </Row>
      </Group>
    </>
  );
}

export function NotesPane() {
  const m = useMiscPrefs();
  return (
    <>
      <Group title="Notes">
        <Row id="notes-beside" help={m.beside ? "A note is kept for the second pane." : "No note is kept: Ctrl/Cmd-click a note to open it beside the one you are editing."}>
          <button type="button" className="sx-btn" disabled={!m.beside} onClick={() => setMisc({ beside: null })}>
            Forget it
          </button>
        </Row>
      </Group>
      <PictureWords />
      <Speaking />
      <Group title="Prompt book">
        <Row id="book-spread" className="switch-row">
          {(l) => <Switch checked={m.spread} labelledBy={l} onChange={(v) => setMisc({ spread: v })} />}
        </Row>
      </Group>
    </>
  );
}

/** Words in pictures (B-129): off until switched on; says what is missing instead of failing quietly. */
function PictureWords() {
  const qc = useQueryClient();
  const { data: s } = useSettings();
  const { data: reading } = useQuery({ queryKey: ["picture-reading"], queryFn: api.pictureReading, refetchInterval: 5_000 });
  const change = (on: boolean) =>
    void api
      .updateSettings({ picture_text: on })
      .then((u) => {
        qc.setQueryData(["settings"], u);
        void qc.invalidateQueries({ queryKey: ["picture-reading"] });
      })
      .catch((e: Error) => toast.error(e.message));
  const state = !reading
    ? ""
    : !reading.available
      ? "Needs Tesseract on this computer (Ubuntu: sudo apt install tesseract-ocr, macOS: brew install tesseract). Nothing is downloaded by the app."
      : s?.picture_text
        ? `${reading.done} read, ${reading.waiting} to go.`
        : "Off. Switching it off forgets what was read.";
  return (
    <Group title="Pictures" footer="Read on this computer only. Pictures of locked notes and boards are never read, and locking forgets their words. Backups made while it is on hold the words, also of pictures locked later.">
      <Row id="picture-text" className="switch-row" help={`Search finds words in pictures of notes and boards. ${state}`}>
        {(l) => <Switch checked={!!s?.picture_text} labelledBy={l} disabled={!s || (!reading?.available && !s.picture_text)} onChange={change} />}
      </Row>
    </Group>
  );
}

/** Speaking instead of typing (B-141, B-178): one click sets it up, then a try and the choices. */
function Speaking() {
  const qc = useQueryClient();
  const { data: s } = useSettings();
  // the same query as the microphones use; asked again each second while the set-up runs
  const { data: speech } = useQuery({
    queryKey: ["speech"],
    queryFn: api.speechStatus,
    refetchInterval: (q) => (["installing", "fetching", "checking"].includes(q.state.data?.install.state ?? "") ? 1000 : false),
  });
  const [tried, setTried] = useState("");
  const step = speech?.install.state ?? "idle";
  const running = step === "installing" || step === "fetching" || step === "checking";
  const setUp = !running && !!speech?.installed && speech.engine_installed;
  // a set-up that ends switches speaking on, on the server
  useEffect(() => {
    if (setUp) void qc.invalidateQueries({ queryKey: ["settings"] });
  }, [setUp, qc]);
  const change = (patch: Parameters<typeof saveServer>[1]) => {
    saveServer(qc, patch);
    setTimeout(() => void qc.invalidateQueries({ queryKey: ["speech"] }), 500);
  };
  const ask = (call: () => ReturnType<typeof api.speechStatus>) =>
    void call()
      .then((now) => qc.setQueryData(["speech"], now))
      .catch((e: Error) => toast.error(e.message));
  const tryIt = () => {
    setTried("Trying…");
    void api
      .speechTest()
      .then((r) => setTried(`It works: a second of silence took ${r.seconds} s.`))
      .catch((e: Error) => setTried(e.message));
  };
  const mb = (bytes: number) => Math.round(bytes / 1_000_000);
  const setUpHelp = !speech
    ? ""
    : step === "installing"
      ? "Adding the speech engine…"
      : step === "fetching"
        ? `Fetching the model: ${mb(speech.install.done)} of ${mb(speech.install.total)} MB.`
        : step === "checking"
          ? "Checking and unpacking (about a minute)…"
          : step === "failed"
            ? `Not set up: ${speech.install.why}.`
            : setUp
              ? "Ready. It runs only on this computer."
              : !speech.can_install
                ? "This installation cannot add the built-in engine. Your own whisper.cpp works instead (docs/speaking.md)."
                : speech.installed
                  ? "The model is there; the engine has to be added once more (about 20 MB)."
                  : `Set up voice: fetches about ${mb(speech.install.total)} MB once from GitHub, runs only on this computer.`;
  const engine = speech?.engine ?? "";
  return (
    <Group title="Speaking" footer="The sound goes to PersonalOS on your own computer and its speech engine, never to a cloud, and is not saved.">
      <Row id="speaking-setup" help={setUpHelp}>
        {running ? (
          <>
            <progress aria-label="Voice set-up" max={step === "fetching" ? speech?.install.total : undefined} value={step === "fetching" ? speech?.install.done : undefined} />
            <button type="button" className="sx-btn" onClick={() => ask(api.speechCancelInstall)}>
              Cancel
            </button>
          </>
        ) : setUp ? (
          <span className="faint">Ready</span>
        ) : (
          <button type="button" className="sx-btn primary" disabled={!speech?.can_install} onClick={() => ask(api.speechInstall)}>
            {step === "failed" ? "Try again" : "Set up voice"}
          </button>
        )}
      </Row>
      <Row id="speaking" className="switch-row" help={`A microphone button in notes, the Scratchpad and quick capture, or hold ${HOLD_KEYS}.`}>
        {(l) => <Switch checked={!!s?.speaking} labelledBy={l} disabled={!s || (!speech?.available && !s.speaking)} onChange={(speaking) => change({ speaking })} />}
      </Row>
      <VoiceRows />
      <Row id="speaking-test" help={tried || "Runs the engine once, without the microphone."}>
        <button type="button" className="sx-btn" disabled={!speech?.available} onClick={tryIt}>
          Try it
        </button>
      </Row>
      {engine === "whisper" && (
        <Row id="speaking-language" help={`whisper.cpp with the model ${speech?.model.split("/").pop()}.`}>
          <select className="sx-select" aria-label="Spoken language" value={s?.speaking_language ?? "auto"} disabled={!s} onChange={(e) => change({ speaking_language: e.target.value as "auto" | "de" | "en" })}>
            <option value="auto">Recognise it</option>
            <option value="de">German</option>
            <option value="en">English</option>
          </select>
        </Row>
      )}
      <Row id="speaking-engine" help={engine === "parakeet" ? "The built-in engine recognises the language by itself." : undefined}>
        <select className="sx-select" aria-label="Engine used" value={s?.speaking_engine ?? "auto"} disabled={!s} onChange={(e) => change({ speaking_engine: e.target.value as "auto" | "parakeet" | "whisper" })}>
          <option value="auto">Automatic</option>
          <option value="parakeet" disabled={!speech?.engines.includes("parakeet")}>
            Built-in
          </option>
          <option value="whisper" disabled={!speech?.engines.includes("whisper")}>
            whisper.cpp
          </option>
        </select>
      </Row>
      <Row id="speaking-words" stack help="One word or name a line, at most 200, spelled as you want it. The built-in engine then prefers them; recognising takes about twice as long. Saved when you leave the box.">
        <textarea
          className="input"
          rows={5}
          style={{ width: "100%", height: "auto", lineHeight: 1.5, padding: "0.4rem 0.6rem", resize: "vertical" }}
          aria-label="My words"
          placeholder={"Lidar\nPunktwolke"}
          disabled={!s}
          key={s?.speaking_words}
          defaultValue={s?.speaking_words}
          onBlur={(e) => e.target.value !== s?.speaking_words && change({ speaking_words: e.target.value })}
        />
      </Row>
    </Group>
  );
}

export function BoardsPane() {
  const m = useMiscPrefs();
  return (
    <>
    <Group title="Canvas">
      <Row id="board-minimap" className="switch-row">
        {(l) => <Switch checked={m.minimap} labelledBy={l} onChange={(v) => setMisc({ minimap: v })} />}
      </Row>
      <Row id="board-smart" className="switch-row">
        {(l) => <Switch checked={m.smart} labelledBy={l} onChange={(v) => setMisc({ smart: v })} />}
      </Row>
    </Group>
    <Group title="Showing a board to others" footer="It protects against looking, not against someone who can use this computer. In a video call share that window, not the whole screen: the window is what keeps the rest private. Notifications of the computer are not part of it; turn on Do not disturb.">
      <Row id="board-share" label="Share view" help="One board in its own window, with its drawing tools and presenting, and nothing else of the app. On a board: More, or Alt+Shift+V. Elsewhere Alt+Shift+V starts an empty one. F is full screen.">
        <button type="button" className="sx-btn" onClick={() => void openShare(null)}>
          New empty board
        </button>
      </Row>
    </Group>
    </>
  );
}

/* ----------------------------------------------------------- Work & Calendar */

const DAY_NAMES = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

export function WorkPane() {
  const { data: s } = useSettings();
  const qc = useQueryClient();
  const zones = useMemo(() => {
    try {
      return (Intl as unknown as { supportedValuesOf: (k: string) => string[] }).supportedValuesOf("timeZone");
    } catch {
      return ["Europe/Berlin", "Europe/London", "America/New_York", "Asia/Kolkata", "UTC"];
    }
  }, []);
  if (!s) return <div className="sx-empty">Loading…</div>;
  const save = async (changes: Partial<WorkspaceSettings>) => {
    try {
      const updated = await api.updateSettings(changes);
      qc.setQueryData(["settings"], updated);
      setWorkspaceTimeZone(updated.timezone);
      void qc.invalidateQueries();
      toast.success("Settings saved");
    } catch (e) {
      toast.error((e as Error).message);
    }
  };
  return (
    <>
      <Group title="Time" footer="Used for “today”, meeting times and automatic capacity (working hours − meetings − buffer). Saved to your workspace as you change it.">
        <Row id="work-timezone">
          <select className="sx-select" value={s.timezone} aria-label="Time zone" onChange={(e) => void save({ timezone: e.target.value })}>
            {zones.map((z) => (
              <option key={z} value={z}>
                {z.replace(/_/g, " ")}
              </option>
            ))}
          </select>
        </Row>
        <Row id="work-hours" help={`${formatMinutes(s.work_minutes)} per workday`}>
          <input className="input" type="time" style={{ width: "8.6rem" }} defaultValue={s.work_start} key={`ws-${s.work_start}`} aria-label="Work starts" onBlur={(e) => e.target.value !== s.work_start && void save({ work_start: e.target.value })} />
          <span className="faint">to</span>
          <input className="input" type="time" style={{ width: "8.6rem" }} defaultValue={s.work_end} key={`we-${s.work_end}`} aria-label="Work ends" onBlur={(e) => e.target.value !== s.work_end && void save({ work_end: e.target.value })} />
        </Row>
        <Row id="work-days">
          <div className="segmented" role="group" aria-label="Workdays">
            {DAY_NAMES.map((d, i) => (
              <button
                key={d}
                type="button"
                aria-pressed={s.workdays.includes(i)}
                onClick={() => {
                  const next = s.workdays.includes(i) ? s.workdays.filter((x) => x !== i) : [...s.workdays, i];
                  if (next.length) void save({ workdays: next });
                }}
              >
                {d}
              </button>
            ))}
          </div>
        </Row>
      </Group>
      <Advanced cat="work">
      <Group title="Capacity and sprints">
        <Row id="work-buffer">
          <Segmented label="Buffer" value={s.buffer_percent} options={[0, 10, 15, 20, 30].map((b) => [b, `${b}%`] as const)} onChange={(b) => void save({ buffer_percent: b })} />
        </Row>
        <Row id="work-default-task">
          <div style={{ width: "8rem" }}>
            <DurationInput label="Default task time" placeholder="0 = don't count" value={s.default_task_minutes || null} onSave={(m) => void save({ default_task_minutes: m ?? 0 })} />
          </div>
        </Row>
        <Row id="work-sprint">
          <Segmented label="Sprint length" value={s.sprint_length_days} options={[7, 14, 21].map((d) => [d, `${d / 7} week${d > 7 ? "s" : ""}`] as const)} onChange={(d) => void save({ sprint_length_days: d })} />
        </Row>
      </Group>
      </Advanced>
    </>
  );
}

/* ------------------------------------------------------- the reused sections */

export const NotificationsPane = () => (
  <Block id="reminders">
    <ReminderSettings />
  </Block>
);
export const GadgetsPane = () => (
  <Block id="gadgets">
    <GadgetSettings />
  </Block>
);
export const AiPane = () => (
  <>
    <Block id="ai">
      <AiSettings />
    </Block>
    <AskSwitch />
  </>
);

/** Ask and prepare (B-140): one switch; off leaves no trace of it. */
function AskSwitch() {
  const qc = useQueryClient();
  const { data: s } = useSettings();
  const change = (on: boolean) =>
    void api
      .updateSettings({ ask_ai: on })
      .then((u) => {
        qc.setQueryData(["settings"], u);
        void qc.invalidateQueries({ queryKey: ["ask-status"] });
      })
      .catch((e: Error) => toast.error(e.message));
  return (
    <Group title="Ask and prepare" footer="Only with a model on this computer. It reads what it looks up; locked notes and boards, the vault and scratch pads are never read. Nothing changes until you approve the steps.">
      <Row id="ask-ai" className="switch-row" help={`In the Assistant and with “ask …” in the command menu${keyHint("app.palette")}: the model looks things up itself, and prepares steps for your week, a meeting or a note.`}>
        {(l) => <Switch checked={!!s?.ask_ai} labelledBy={l} disabled={!s} onChange={change} />}
      </Row>
    </Group>
  );
}

export function PrivacyPane() {
  const { data: health } = useHealth();
  return (
    <>
      <Block id="lock">
        <LockSettings />
      </Block>
      <Group title="Privacy" footer="Everything runs on this machine. No telemetry, no cloud calls, no account.">
        <Row id="privacy-workspace" help={health?.demo ? "Demo workspace with synthetic data" : "Your private workspace"}>
          <span className={health?.demo ? "chip orange" : "chip green"}>{health?.demo ? "Demo" : "Private"}</span>
        </Row>
      </Group>
    </>
  );
}

export function BackupPane() {
  return (
    <>
      <SyncedWarnings />
      <Block id="backup">
        <BackupSettings />
      </Block>
      <Block id="backup-copy">
        <BackupCopy />
      </Block>
      <Block id="free-space">
        <FreeSpace />
      </Block>
      <Block id="board-versions">
        <BoardVersionSpace />
      </Block>
      <ExportAll />
      <Group title="Command line" footer="Archives are verified and checksummed. A restore moves your current data aside and saves a safety backup first; nothing is deleted without you choosing it.">
        <Row id="import-data" help="Todoist, Trello, Notion, Jira, Microsoft To Do and Planner, Excel, Markdown, OneNote or Evernote exports, meeting logs. A dry run is the default; --apply backs up first." stack>
          <div className="sx-code">ppos import --help</div>
          <div className="sx-help">Guide: docs/importing.md</div>
        </Row>
        <Row id="backup-cli" stack>
          <div className="sx-code">ppos backup · ppos restore &lt;archive&gt; · ppos export</div>
          <div className="sx-help">Guide: docs/data-and-backups.md</div>
        </Row>
      </Group>
    </>
  );
}

export function KeyboardPane() {
  const ui = useUi();
  useKeymap();
  return (
    <>
      <ShortcutSettings />
      <Group>
        <Row id="shortcuts" label="Shortcuts dialog" help="Open the list as a dialog from anywhere.">
          <button type="button" className="sx-btn" onClick={ui.openShortcuts}>
            Show {keyLabel("app.help") && <Keys combo={keyLabel("app.help")} />}
          </button>
        </Row>
      </Group>
    </>
  );
}

export const UpdatesPane = () => <UpdateSettings />;

export function AboutPane() {
  const { data: health } = useHealth();
  const version = useRunningVersion(health?.build);
  return (
    <>
      <Group title="This app">
        <Row id="about-version" help={[`App ${health?.version ?? "…"}`, version, `database schema v${health?.schema_version ?? "…"}`].filter(Boolean).join(" · ")}>
          <span className={health?.demo ? "chip orange" : "chip green"}>{health?.demo ? "Demo" : "Private"}</span>
        </Row>
        <Row id="about-data" stack>
          <div style={{ display: "flex", gap: 6, alignItems: "center" }}>
            <HardDrive size={14} aria-hidden />
            <div className="sx-code">{health?.data_dir ?? "…"}</div>
          </div>
        </Row>
      </Group>
      <Group title="Documentation" footer="The guides are in the docs folder of the project.">
        <Row id="about-docs" stack>
          <div className="sx-code">docs/importing.md · docs/data-and-backups.md · docs/design-system.md · docs/architecture.md</div>
        </Row>
      </Group>
    </>
  );
}

export const PANES: Record<CategoryId, () => JSX.Element> = {
  general: GeneralPane,
  appearance: AppearancePane,
  sidebar: SidebarPane,
  layouts: LayoutsPane,
  today: TodayPane,
  week: WeekPane,
  tasks: TasksPane,
  notes: NotesPane,
  boards: BoardsPane,
  work: WorkPane,
  notifications: NotificationsPane,
  gadgets: GadgetsPane,
  ai: AiPane,
  privacy: PrivacyPane,
  backup: BackupPane,
  keyboard: KeyboardPane,
  updates: UpdatesPane,
  about: AboutPane,
};
