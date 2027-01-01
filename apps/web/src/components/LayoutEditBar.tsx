import { ACTIONS } from "../lib/actions";
import { startsAny } from "../lib/keymap";
import { isPlain, stepsOf } from "../lib/keys";
import { Check, Plus, Redo2, RotateCcw, Undo2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { layoutDrag } from "../lib/layoutEdit";
import { DOCK_MODES, SIDEBAR_MODES } from "../lib/layoutModel";
import { cancelEdit, draftChanged, editDraft, getLayoutStore, redoDraft, resetDraft, subscribeLayout, saveDraft, undoDraft, useDraft, type SaveResult } from "../lib/layoutStore";
import { cx } from "../lib/util";
import { Dialog } from "./primitives";
import { addWidgetToDraft } from "./WidgetGrid";
import { WIDGETS } from "./widgetRegistry";

const SIDEBAR_LABEL: Record<string, string> = { always: "Always shown", hover: "Show on hover", icons: "Icons only" };
const DOCK_LABEL: Record<string, string> = { shown: "Always shown", hover: "Show on hover", hidden: "Hidden" };

/** The width the page area has now (both panels are open while editing) and the width it will have with the panels as this layout says. */
function usePageWidth(sbMode: string, dockMode: string) {
  const [v, setV] = useState<{ now: number; real: number } | null>(null);
  useEffect(() => {
    const calc = () => {
      const g = document.querySelector<HTMLElement>(".lw-grid");
      if (!g) return;
      const now = g.clientWidth;
      const sb = document.querySelector(".sidebar")?.getBoundingClientRect().width ?? 0;
      const rail = document.querySelector(".rail")?.getBoundingClientRect().width ?? 0;
      const rem = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
      const realSb = sbMode === "always" ? sb : sbMode === "icons" ? 4 * rem : 0;
      const realRail = dockMode === "shown" ? rail : 0;
      const next = { now: Math.round(now), real: Math.round(now + (sb - realSb) + (rail - realRail)) };
      setV((o) => (o && o.now === next.now && o.real === next.real ? o : next));
    };
    calc();
    const ro = new ResizeObserver(calc);
    ro.observe(document.body);
    return () => ro.disconnect();
  }, [sbMode, dockMode]);
  return v;
}

const typing = (t: EventTarget | null) => t instanceof HTMLElement && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));

/**
 * Keys while editing: Ctrl+Z / Ctrl+Shift+Z (or Ctrl+Y) undo and redo, Esc leaves (asking first when there are changes), and the
 * app's other shortcuts are paused with a short explanation, so a stray letter never opens a dialog over the work.
 */
function useEditKeys(changed: boolean, ask: () => void) {
  const state = useRef({ changed, ask });
  state.current = { changed, ask };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing) return;
      const dialog = !!document.querySelector('[role="dialog"], [role="menu"]');
      const mod = e.metaKey || e.ctrlKey;
      const k = e.key.toLowerCase();
      const stop = () => (e.preventDefault(), e.stopImmediatePropagation());
      if (mod && !e.altKey && (k === "z" || k === "y") && !typing(e.target) && !dialog) {
        stop();
        if (k === "y" || e.shiftKey) redoDraft();
        else undoDraft();
        return;
      }
      if (e.key === "Escape" && layoutDrag.active) return; // the drag cancels itself; the edit goes on
      if (e.key === "Escape" && !dialog && !typing(e.target)) {
        stop();
        if (state.current.changed) state.current.ask();
        else cancelEdit();
        return;
      }
      if (dialog) return;
      const step = stepsOf(e)[0];
      const app = ACTIONS.filter((a) => a.scope === "app" && (a.id.startsWith("go.") || PAUSED.includes(a.id))).map((a) => a.id);
      const paused = !!step && startsAny(e, app) && (!isPlain(step) || !typing(e.target));
      if (paused) {
        stop();
        toast("Shortcuts are paused while you edit the layout", { id: "edit-keys", description: "Press Save or Cancel (Esc) first." });
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);
}

/** The toolbar of edit mode: layout name, hidden widgets to add, Undo, Redo, Reset, Save, Save as new, Cancel. Nothing is stored until Save. */
/** Keys that wait until the layout is saved or cancelled. */
const PAUSED = ["app.palette", "app.scratch2", "app.capture", "app.help", "app.search", "app.week-focus", "app.sidebar", "app.dock"];

export function LayoutEditBar({ page = "today", narrow, fewer }: { page?: string; narrow?: boolean; fewer?: boolean }) {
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
    if (r.ok) sayUnlessRefused(what);
    else if (r.conflict) setConflict(true);
    else toast(r.message);
  };
  const save = async (opts?: { asNew?: string; force?: boolean }) => {
    setBusy(true);
    try {
      finish(await saveDraft(opts), opts?.asNew !== undefined || d.fromStandard ? "Saved as your own layout" : "Layout saved");
    } finally {
      setBusy(false);
    }
  };
  const [leave, setLeave] = useState(false);
  useEditKeys(changed, () => setLeave(true));
  const width = usePageWidth(d.layout.sidebar.mode, d.layout.rightPanel.mode);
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
        {width && (
          <span className="faint edit-width" title="The width of the page area, which decides how many columns the widgets get">
            Page area {width.now.toLocaleString()} px{width.real !== width.now ? `, ${width.real.toLocaleString()} px once saved` : ""}
          </span>
        )}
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
        <button type="button" className="btn sm ghost" onClick={() => (changed ? setLeave(true) : cancelEdit())}>
          <X /> Cancel
        </button>
      </div>
      {narrow && <p className="edit-note">This window is too narrow to move or resize widgets, so they sit in one column. Widen it to 900 px or more.</p>}
      {!narrow && fewer && <p className="edit-note">At this window width the page shows fewer columns. Here it is drawn in 12 so you can edit it.</p>}
      <LeaveEditDialog open={leave} onClose={() => setLeave(false)} onDone={() => setLeave(false)} />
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

/** "Saved", unless the server then refuses the layouts: the refusal takes this message's place, so there is only one. */
function sayUnlessRefused(what: string) {
  toast.success(what, { id: "layouts-full", description: undefined });
  const off = subscribeLayout(() => {
    const s = getLayoutStore();
    if (s.sync !== "refused" || !s.syncMessage) return;
    toast.error(s.syncMessage, { id: "layouts-full", description: "Your changes are kept in this browser until then." });
    off();
  });
  setTimeout(off, 15_000);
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
                else if (r.conflict) toast("This layout was changed in another window. Use Save in the edit bar to choose what to do.");
                else toast(r.message);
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
