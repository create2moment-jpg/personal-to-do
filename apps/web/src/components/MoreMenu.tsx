import { NAV_GROUPS, SETTINGS_ITEM } from "../lib/nav";
import type { ViewId } from "../lib/ui-store";
import { Dialog } from "./primitives";
import "../styles/planning.css";

/** Phone navigation: every view that does not fit in the bottom bar. */
export function MoreMenu({ open, view, onClose, onNavigate }: { open: boolean; view: ViewId; onClose: () => void; onNavigate: (v: ViewId) => void }) {
  return (
    <Dialog open={open} onClose={onClose} label="All views" width={420}>
      <nav className="more-menu" aria-label="All views">
        {[...NAV_GROUPS, { label: "", items: [SETTINGS_ITEM] }].map((g) => (
          <section key={g.label || "settings"}>
            {g.label && <div className="section-label">{g.label}</div>}
            <div className="more-grid">
              {g.items
                .filter((n) => !n.phase)
                .map((n) => (
                  <button
                    key={n.id}
                    className={n.id === view ? "more-item active" : "more-item"}
                    onClick={() => {
                      onNavigate(n.id);
                      onClose();
                    }}
                  >
                    <n.icon /> {n.label}
                  </button>
                ))}
            </div>
          </section>
        ))}
      </nav>
    </Dialog>
  );
}
