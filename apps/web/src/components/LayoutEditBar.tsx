import { Check, Plus, Redo2, RotateCcw, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { DOCK_MODES, SIDEBAR_MODES } from "../lib/layoutModel";
import { cancelEdit, draftChanged, editDraft, redoDraft, resetDraft, saveDraft, undoDraft, useDraft, type SaveResult } from "../lib/layoutStore";
import { cx } from "../lib/util";
import { Dialog } from "./primitives";
import { addWidgetToDraft } from "./WidgetGrid";
import { WIDGETS } from "./widgetRegistry";

const SIDEBAR_LABEL: Record<string, string> = { always: "Always shown", hover: "Show on hover", icons: "Icons only" };
const DOCK_LABEL: Record<string, string> = { shown: "Always shown", hover: "Show on hover", hidden: "Hidden" };

/** The toolbar of edit mode: layout name, hidden widgets to add, Undo, Redo, Reset, Save, Save as new, Cancel. Nothing is stored until Save. */
export function LayoutEditBar({ page = "today", narrow }: { page?: string; narrow?: boolean }) {
  const draft = useDraft();
  const [asNew, setAsNew] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [busy, setBusy] = useState(false);
  const bar = useRef<HTMLDivElement>(null);
  const d = draft!;
  const changed = draftChanged(d);
  useEffect(() => {
    bar.current?.querySelector<HTMLElement>("[data-first]")?.focus({ preventScroll: true });
  }, []);
  const hidden = (d.layout.pages[page]?.widgets ?? []).filter((w) => w.hidden && WIDGETS[page]?.[w.id]);
  const finish = (r: SaveResult, what: string) => {
    if (r.ok) toast.success(what);
    else setConflict(true);
  };
  const save = async (opts?: { asNew?: string; force?: boolean }) => {
    setBusy(true);
    try {
      finish(await saveDraft(opts), opts?.asNew !== undefined || d.fromStandard ? "Saved as your own layout" : "Layout saved");
    } finally {
      setBusy(false);
    }
  };
  const label = d.fromStandard ? `${d.original.name} (editing a copy)` : d.layout.name;
  return (
    <div className="edit-bar" ref={bar} role="region" aria-label="Edit layout">
      <div className="edit-bar-row">
        <div className="edit-bar-title">
          <strong>Edit layout</strong>
          {d.fromStandard ? (
            <span className="edit-name faint">{label}</span>
          ) : (
            <input
              className="edit-name-input"
              aria-label="Layout name"
              value={d.layout.name}
              maxLength={60}
              onChange={(e) => editDraft((l) => ({ ...l, name: e.target.value }))}
              onBlur={() => d.layout.name.trim() || editDraft((l) => ({ ...l, name: d.original.name }))}
            />
          )}
        </div>
        <label className="edit-mode-pick">
          <span>Sidebar</span>
          <select value={d.layout.sidebar.mode} onChange={(e) => editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, mode: e.target.value as never } }))}>
            {SIDEBAR_MODES.map((m) => (
              <option key={m} value={m}>
                {SIDEBAR_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <label className="edit-mode-pick">
          <span>Right panel</span>
          <select value={d.layout.rightPanel.mode} onChange={(e) => editDraft((l) => ({ ...l, rightPanel: { ...l.rightPanel, mode: e.target.value as never } }))}>
            {DOCK_MODES.map((m) => (
              <option key={m} value={m}>
                {DOCK_LABEL[m]}
              </option>
            ))}
          </select>
        </label>
        <span className="edit-bar-spacer" />
        <button type="button" className="btn sm ghost" onClick={undoDraft} disabled={!d.past.length} aria-label="Undo">
          <Undo2 /> <span className="hide-sm">Undo</span>
        </button>
        <button type="button" className="btn sm ghost" onClick={redoDraft} disabled={!d.future.length} aria-label="Redo">
          <Redo2 /> <span className="hide-sm">Redo</span>
        </button>
        <button type="button" className="btn sm ghost" onClick={resetDraft} disabled={!changed} title="Back to how this layout was when you started">
          <RotateCcw /> <span className="hide-sm">Reset</span>
        </button>
        <span className="edit-bar-sep" aria-hidden />
        <button type="button" className="btn sm" onClick={() => setAsNew(uniqueSuggestion(d.layout.name))} disabled={busy}>
          Save as new…
        </button>
        <button type="button" className="btn sm primary" data-first onClick={() => void save()} disabled={busy || (!changed && !d.fromStandard)}>
          <Check /> Save
        </button>
        <button type="button" className="btn sm ghost" onClick={cancelEdit}>
          <X /> Cancel
        </button>
      </div>
      {narrow && <p className="edit-note">This window is narrow, so widgets are in one column. Sidebar tabs and the right panel can still be changed here; make the window wider (1000 px or more) to move and resize widgets.</p>}
      <div className="edit-bar-row edit-tray" aria-label="Hidden widgets">
        <span className="faint edit-tray-label">Hidden widgets</span>
        {hidden.length === 0 && <span className="faint">None: every widget is on the page.</span>}
        {hidden.map((w) => {
          const def = WIDGETS[page]![w.id]!;
          const Icon = def.icon;
          return (
            <button key={w.id} type="button" className="chip-add" onClick={() => addWidgetToDraft(page, def)} aria-label={`Add ${def.title} back to the page`}>
              <Plus aria-hidden /> <Icon aria-hidden /> {def.title}
            </button>
          );
        })}
        <span className="faint edit-hint">Drag a widget by its title, or focus it and use the arrow keys (Shift to resize, Delete to hide).</span>
      </div>

      <Dialog open={asNew !== null} onClose={() => setAsNew(null)} label="Save as a new layout" width={420}>
        {asNew !== null && (
          <form
            className="wg-dialog"
            onSubmit={(e) => {
              e.preventDefault();
              const name = asNew.trim();
              if (!name) return;
              setAsNew(null);
              void save({ asNew: name });
            }}
          >
            <h3>Save as a new layout</h3>
            <div className="wg-dialog-body">
              <label className="sx-label" htmlFor="lay-new-name">
                Name
              </label>
              <input id="lay-new-name" className="input" autoFocus value={asNew} maxLength={60} onChange={(e) => setAsNew(e.target.value)} />
              <p className="faint">{d.fromStandard ? `${d.original.name} stays as it is.` : `“${d.original.name}” keeps its saved version.`}</p>
            </div>
            <div className="wg-dialog-foot">
              <button type="button" className="btn ghost" onClick={() => setAsNew(null)}>
                Cancel
              </button>
              <button type="submit" className="btn primary" disabled={!asNew.trim()}>
                <Check /> Save
              </button>
            </div>
          </form>
        )}
      </Dialog>

      <Dialog open={conflict} onClose={() => setConflict(false)} label="Layout changed elsewhere" width={460}>
        {conflict && (
          <div className="wg-dialog">
            <h3>This layout was changed in another window</h3>
            <div className="wg-dialog-body">
              <p>Someone (probably you) saved “{d.original.name}” while you were editing. You can replace that version with yours, keep both by saving yours as a new layout, or carry on editing.</p>
            </div>
            <div className="wg-dialog-foot">
              <button type="button" className="btn ghost" onClick={() => setConflict(false)}>
                Keep editing
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  setConflict(false);
                  void save({ asNew: uniqueSuggestion(`${d.layout.name}`) });
                }}
              >
                Save as new
              </button>
              <button
                type="button"
                className="btn primary"
                onClick={() => {
                  setConflict(false);
                  void save({ force: true });
                }}
              >
                Replace theirs
              </button>
            </div>
          </div>
        )}
      </Dialog>
    </div>
  );
}

const uniqueSuggestion = (name: string) => (/\(copy\)$/.test(name) ? name : `${name} (copy)`);

/** Leaving edit mode with unsaved changes: Save, Discard or Keep editing. */
export function LeaveEditDialog({ open, onClose, onDone }: { open: boolean; onClose: () => void; onDone: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onClose={onClose} label="Unsaved layout changes" width={440}>
      {open && (
        <div className="wg-dialog">
          <h3>You have unsaved layout changes</h3>
          <div className="wg-dialog-body">
            <p>Save them, throw them away, or go back and keep editing.</p>
          </div>
          <div className="wg-dialog-foot">
            <button type="button" className="btn ghost" onClick={onClose}>
              Keep editing
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                cancelEdit();
                onDone();
              }}
            >
              Discard
            </button>
            <button
              type="button"
              className={cx("btn primary")}
              disabled={busy}
              onClick={async () => {
                setBusy(true);
                const r = await saveDraft();
                setBusy(false);
                if (r.ok) onDone();
                else toast("This layout was changed in another window. Use Save in the edit bar to choose what to do.");
              }}
            >
              <Check /> Save
            </button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
