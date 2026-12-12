import { ALL_NAV, GOTO_KEYS } from "../lib/nav";
import { MOD } from "../lib/platform";
import { Dialog, Keys } from "./primitives";

const GLOBAL: [string, string][] = [
  ["Command menu / search", `${MOD} K`],
  ["Search (same menu)", "/"],
  ["Quick capture", "C"],
  ["Understand plain language in capture", `${MOD} I`],
  ["Keyboard shortcuts", "?"],
  ["Zoom in", `${MOD} Alt =`],
  ["Zoom out", `${MOD} Alt -`],
  ["Reset zoom to 100%", `${MOD} Alt 0`],
  ["Week: focus mode (hide sidebar, gadgets, Topics)", "\\"],
];

const TASKS: [string, string][] = [
  ["Open focused task", "↵"],
  ["Complete focused task (any list)", "X"],
  ["Pick up / drop task (keyboard)", "Space"],
  ["Move picked-up task", "← ↑ → ↓"],
  ["Save capture, keep open", `${MOD} ↵`],
  ["Close panel (saves what you typed)", "Esc"],
  ["Prompt Book: previous / next page", "← →"],
  ["New version of note", `${MOD} S`],
];

// Generated from the same table the G chords use, so the list can't drift from what works.
const GO_TO: [string, string][] = Object.entries(GOTO_KEYS).map(([key, view]) => [`Go to ${ALL_NAV.find((n) => n.id === view)?.label ?? view}`, `G ${key.toUpperCase()}`]);

const SHORTCUTS: [string, string][] = [...GLOBAL, ...GO_TO, ...TASKS];

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" width={720}>
      <div style={{ padding: "18px 22px 0" }}>
        <h3 style={{ fontSize: "1.2143rem", fontWeight: 650 }}>Keyboard shortcuts</h3>
        <p className="muted" style={{ margin: "4px 0 0", fontSize: "0.9286rem" }}>
          Everything is reachable without the mouse.
        </p>
      </div>
      <div className="shortcuts-grid">
        {SHORTCUTS.map(([label, combo]) => (
          <div key={label} className="shortcut">
            <span>{label}</span>
            <span>
              <Keys combo={combo} />
            </span>
          </div>
        ))}
      </div>
    </Dialog>
  );
}
