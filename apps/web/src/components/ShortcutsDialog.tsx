import { layoutShortcutRows } from "../lib/layoutEdit";
import { useLayoutStore } from "../lib/layoutStore";
import { IS_APPLE } from "../lib/platform";
import { useKeymap } from "../lib/keymap";
import { currentShortcuts } from "../lib/shortcuts";
import { Dialog, Keys } from "./primitives";

export function ShortcutsDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  useLayoutStore(); // a shortcut changed in the list shows here
  useKeymap(); // the owner's own keys
  return (
    <Dialog open={open} onClose={onClose} label="Keyboard shortcuts" width={720}>
      <div style={{ padding: "18px 22px 0" }}>
        <h3 style={{ fontSize: "1.2143rem", fontWeight: 650 }}>Keyboard shortcuts</h3>
        <p className="muted" style={{ margin: "4px 0 0", fontSize: "0.9286rem" }}>
          Everything is reachable without the mouse.
        </p>
      </div>
      <div className="shortcuts-grid">
        {[...currentShortcuts(), ...layoutShortcutRows(IS_APPLE)].map(([label, combo]) => (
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
