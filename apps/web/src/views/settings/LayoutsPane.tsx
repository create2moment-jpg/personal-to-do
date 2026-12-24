import { actionWithCombo } from "../../lib/keymap";
import { Check, Copy, Download, FilePlus2, MoreHorizontal, Pencil, Star, TextCursorInput, Trash2, Upload, X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Group, Row, Select } from "../../components/settings/controls";
import { Keys } from "../../components/primitives";
import { CATALOG } from "../../lib/layoutCatalog";
import { beginLayoutEdit, switchToLayout } from "../../lib/layoutEdit";
import { comboLabel, comboOf, shortcutProblem, shortcutsOf } from "../../lib/layoutKeys";
import { ALL_NAV } from "../../lib/nav";
import { IS_APPLE } from "../../lib/platform";
import { compact, drawn, isStandardId, type Layout, STANDARD_IDS } from "../../lib/layoutModel";
import { STANDARD_BLURB } from "../../lib/layoutStandard";
import {
  syncText,
  allLayouts,
  createFrom,
  deleteLayout,
  duplicateLayout,
  importLayout,
  layoutFileText,
  parseLayoutFile,
  renameLayout,
  SIZE_CLASSES,
  setQuick,
  setSizeRule,
  setWorkspaceDefault,
  startFresh,
  unreadableText,
  useLayoutStore,
  useWorkspaceDefaultHere,
} from "../../lib/layoutStore";
import { LeftoverDraftBar } from "../../components/LeftoverDraftBar";
import { cx } from "../../lib/util";
import { downloadJson } from "./panes";

/** A tiny drawing of a layout: the sidebar, the right panel and where the widgets of Today sit. */
export function LayoutPreview({ layout }: { layout: Layout }) {
  const w = drawn(layout, "today");
  const placed = compact(w);
  const total = Math.max(40, placed.reduce((m, p) => Math.max(m, p.y + p.h), 0));
  const sb = layout.sidebar.mode === "always" ? 22 : layout.sidebar.mode === "icons" ? 9 : 0;
  const rp = layout.rightPanel.mode === "shown" ? 24 : layout.rightPanel.mode === "hover" ? 6 : 0;
  const mainX = 4 + sb + (sb ? 3 : 0);
  const mainW = 156 - mainX - (rp ? rp + 3 : 0) - 4 + 4;
  const H = 88;
  const sx = mainW / 12;
  const sy = (H - 14) / total;
  const tabs = CATALOG.tabs.filter((t) => !layout.sidebar.hidden.includes(t)).length;
  return (
    <svg className="lay-prev" viewBox="0 0 160 100" role="img" aria-label={`Preview: ${tabs} tabs, right panel ${layout.rightPanel.mode === "hidden" ? "off" : "on"}, ${placed.length} widgets on Today`}>
      <rect x="0.5" y="0.5" width="159" height="99" rx="6" className="lp-frame" />
      <rect x="0.5" y="0.5" width="159" height="7" rx="3" className="lp-bar" />
      {sb > 0 && (
        <g>
          <rect x="4" y="11" width={sb} height="85" rx="3" className="lp-side" />
          {Array.from({ length: Math.min(8, Math.ceil(tabs / 2.5)) }, (_, i) => (
            <rect key={i} x="6.5" y={15 + i * 7.5} width={sb > 12 ? sb - 5 : sb - 5} height="3" rx="1.5" className="lp-tab" />
          ))}
        </g>
      )}
      {rp > 0 && <rect x={156 - rp} y="11" width={rp} height="85" rx="3" className={cx("lp-side", layout.rightPanel.mode === "hover" && "dashed")} />}
      {placed.map((p) => (
        <rect key={p.id} x={mainX + p.x * sx + 0.8} y={11 + p.y * sy + 0.8} width={Math.max(2, p.w * sx - 1.6)} height={Math.max(2.5, p.h * sy - 1.6)} rx="2" className={cx("lp-w", p.id === "board" && "main")} />
      ))}
    </svg>
  );
}

/** A "..." button with a small menu: arrow keys move, Enter picks, Escape closes and gives the focus back. */
function MoreMenu({ label, children }: { label: string; children: (close: () => void) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    root.current?.querySelector<HTMLElement>('[role="menuitem"]')?.focus();
    const away = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", away);
    return () => document.removeEventListener("mousedown", away);
  }, [open]);
  const onKey = (e: React.KeyboardEvent) => {
    const items = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])];
    const i = items.indexOf(document.activeElement as HTMLElement);
    if (e.key === "Escape") {
      e.stopPropagation();
      setOpen(false);
      btn.current?.focus();
    } else if (e.key === "ArrowDown") (e.preventDefault(), items[(i + 1) % items.length]?.focus());
    else if (e.key === "ArrowUp") (e.preventDefault(), items[(i - 1 + items.length) % items.length]?.focus());
    else if (e.key === "Tab") setOpen(false);
  };
  return (
    <span className="lay-more" ref={root} onKeyDown={open ? onKey : undefined}>
      <button ref={btn} type="button" className="sx-btn lay-more-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined} onClick={() => setOpen((o) => !o)}>
        <MoreHorizontal />
      </button>
      {open && (
        <div className="lay-menu" role="menu" id={id} aria-label={label}>
          {children(() => (setOpen(false), btn.current?.focus()))}
        </div>
      )}
    </span>
  );
}

function MenuItem({ icon, danger, hint, onPick, children }: { icon: ReactNode; danger?: boolean; hint?: string; onPick: () => void; children: ReactNode }) {
  return (
    <button type="button" role="menuitem" className={cx("lay-menu-item", danger && "danger")} title={hint} onClick={onPick}>
      {icon}
      {children}
    </button>
  );
}

/** The layout's shortcut (press the button, then the keys) and the page it opens. */
function Quick({ layout }: { layout: Layout }) {
  const st = useLayoutStore();
  const [asking, setAsking] = useState(false);
  const [problem, setProblem] = useState("");
  const layouts = allLayouts(st.doc);
  const combo = shortcutsOf(layouts, st.doc.quick).get(layout.id);
  const stop = () => (setAsking(false), setProblem(""));
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!asking || e.key === "Tab") return;
    e.preventDefault();
    e.stopPropagation(); // not a shortcut to run while it is being chosen
    if (e.key === "Escape") return stop();
    if (e.key === "Backspace" || e.key === "Delete") {
      setQuick(layout.id, { key: "" });
      return stop();
    }
    const next = comboOf(e.nativeEvent);
    if (!next) return;
    const why = shortcutProblem(next, layout.id, layouts, st.doc.quick, IS_APPLE) ?? actionWithCombo(next);
    if (why) return setProblem(why);
    setQuick(layout.id, { key: next });
    stop();
  };
  const pages = ALL_NAV.filter((n) => !n.phase && n.id !== "settings");
  return (
    <div className="lay-quick">
      <span className="lay-quick-line">
        <span className="faint">Shortcut</span>
        <button
          type="button"
          className={cx("lay-key", asking && "asking")}
          aria-label={asking ? `Press the new shortcut for ${layout.name}. Escape leaves it, Backspace removes it.` : `Change the shortcut of ${layout.name}${combo ? ` (${comboLabel(combo, IS_APPLE)})` : ""}`}
          onClick={() => setAsking(true)}
          onBlur={stop}
          onKeyDown={onKeyDown}
        >
          {asking ? "Press the keys…" : combo ? <Keys combo={comboLabel(combo, IS_APPLE)} /> : "None"}
        </button>
        {combo && asking && (
          // (pressing it must not take the focus first, which would end the asking)
          <button type="button" className="lay-key-x" aria-label={`Remove the shortcut of ${layout.name}`} title="Remove the shortcut (Backspace)" onMouseDown={(e) => e.preventDefault()} onClick={() => (setQuick(layout.id, { key: "" }), stop())}>
            <X />
          </button>
        )}
      </span>
      <label className="lay-quick-line">
        <span className="faint">Opens</span>
        <select className="input" aria-label={`Page opened with ${layout.name}`} value={st.doc.quick?.[layout.id]?.page ?? ""} onChange={(e) => setQuick(layout.id, { page: e.target.value })}>
          <option value="">the page you are on</option>
          {pages.map((n) => (
            <option key={n.id} value={n.id}>
              {n.label}
            </option>
          ))}
        </select>
      </label>
      {problem && (
        <p className="lay-key-problem" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}

function Card({ layout, active, isDefault, onDelete }: { layout: Layout; active: boolean; isDefault: boolean; onDelete: () => void }) {
  const own = !isStandardId(layout.id);
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(layout.name);
  const sub = own ? (layout.base ? `Based on ${allLayouts().find((l) => l.id === layout.base)?.name ?? "another layout"}` : "Your own layout") : STANDARD_BLURB[layout.id as (typeof STANDARD_IDS)[number]];
  const edit = () => {
    beginLayoutEdit(layout.id);
  };
  const share = () => {
    const t = layoutFileText(layout.id);
    if (t) downloadJson(`ppos-layout-${layout.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "layout"}.json`, JSON.parse(t));
  };
  return (
    <li className={cx("lay-card", active && "active")} data-layout={layout.id} data-active={active ? "true" : undefined}>
      <LayoutPreview layout={layout} />
      <div className="lay-meta">
        {renaming ? (
          <form
            className="lay-rename"
            onSubmit={(e) => {
              e.preventDefault();
              renameLayout(layout.id, name);
              setRenaming(false);
            }}
          >
            <input className="input" autoFocus aria-label={`New name for ${layout.name}`} value={name} maxLength={60} onChange={(e) => setName(e.target.value)} onKeyDown={(e) => e.key === "Escape" && (e.stopPropagation(), setRenaming(false))} />
            <button type="submit" className="sx-btn" aria-label="Save the name">
              <Check />
            </button>
          </form>
        ) : (
          <h3 className="lay-name">
            {layout.name}
            {active && <span className="lay-badge on">Active</span>}
            {isDefault && <span className="lay-badge">Workspace default</span>}
            {!own && <span className="lay-badge quiet">Standard</span>}
          </h3>
        )}
        <p className="lay-sub">{sub}</p>
      </div>
      <Quick layout={layout} />
      <div className="lay-actions" role="group" aria-label={`${layout.name} actions`}>
        {!active && (
          <button type="button" className="sx-btn" onClick={() => switchToLayout(layout.id)}>
            Use
          </button>
        )}
        <button type="button" className="sx-btn" onClick={edit}>
          <Pencil /> Edit
        </button>
        <MoreMenu label={`More actions for ${layout.name}`}>
          {(close) => (
            <>
              <MenuItem icon={<Copy />} onPick={() => (close(), void duplicateLayout(layout.id))}>
                Duplicate
              </MenuItem>
              {own && (
                <MenuItem icon={<TextCursorInput />} onPick={() => (close(), setName(layout.name), setRenaming(true))}>
                  Rename
                </MenuItem>
              )}
              <MenuItem icon={<Download />} onPick={() => (close(), share())}>
                Export
              </MenuItem>
              {!isDefault && (
                <MenuItem icon={<Star />} onPick={() => (close(), setWorkspaceDefault(layout.id))} hint="Devices that have not picked a layout use this one">
                  Make default
                </MenuItem>
              )}
              {own && (
                <MenuItem icon={<Trash2 />} danger onPick={() => (close(), onDelete())}>
                  Delete
                </MenuItem>
              )}
            </>
          )}
        </MoreMenu>
      </div>
    </li>
  );
}

export function LayoutsPane() {
  const st = useLayoutStore();
  const [del, setDel] = useState<Layout | null>(null);
  const [from, setFrom] = useState("balanced");
  const [name, setName] = useState("");
  const file = useRef<HTMLInputElement>(null);
  const layouts = allLayouts(st.doc);
  const activeName = st.active.name;
  const sizeOptions = [["", "Same as the rest"] as const, ...layouts.map((l) => [l.id, l.name] as const)];
  const here = SIZE_CLASSES.find((c) => c.id === st.sizeClass)!;

  const onImport = async (f: File | undefined) => {
    if (!f) return;
    const parsed = parseLayoutFile(await f.text());
    if (!parsed.ok) return void toast.error(parsed.error);
    const id = importLayout(parsed.layout);
    toast.success(`Imported “${allLayouts().find((l) => l.id === id)?.name ?? parsed.layout.name}”`);
  };

  return (
    <>
      {st.problem && (
        <div className="lay-problem" role="alert">
          <p>{st.problem}</p>
          <p className="faint">The saved data is untouched. You can save a copy of it, or start with an empty list (this replaces it).</p>
          <div className="lay-actions">
            <button type="button" className="sx-btn" onClick={() => downloadJson("ppos-layouts-unreadable.json", JSON.parse(unreadableText()))}>
              <Download /> Save a copy
            </button>
            <button type="button" className="sx-btn danger" onClick={() => void startFresh()}>
              Start fresh
            </button>
          </div>
        </div>
      )}
      <LeftoverDraftBar />
      <section className="sx-group" aria-label="Layouts" data-row-id="layouts-list">
        <h2 className="sx-group-title">Your layouts</h2>
        <p className="lay-status" role="status" aria-live="polite">
          In use here: <strong>{activeName}</strong>
          {st.viaSize && <span className="faint"> (set for this screen size)</span>}
          <span className={cx("lay-sync", st.sync)}>{syncText(st)}</span>
        </p>
        <ul className="lay-grid">
          {layouts.map((l) => (
            <Card key={l.id} layout={l} active={l.id === st.activeId} isDefault={l.id === st.doc.defaultId} onDelete={() => setDel(l)} />
          ))}
        </ul>
        {st.deviceActive && (
          <p className="sx-foot">
            This device uses its own choice.{" "}
            <button type="button" className="link-btn" onClick={useWorkspaceDefaultHere}>
              Follow the workspace default again
            </button>
          </p>
        )}
      </section>

      <Group title="Make a layout">
        <Row id="layouts-new" stack>
          <form
            className="lay-new"
            onSubmit={(e) => {
              e.preventDefault();
              const id = createFrom(from, name.trim() || "New layout");
              if (id) {
                setName("");
                toast.success("Layout created and in use");
              }
            }}
          >
            <label className="lay-field">
              <span>Start from</span>
              <select className="input" value={from} onChange={(e) => setFrom(e.target.value)} aria-label="Start from layout">
                {layouts.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="lay-field grow">
              <span>Name</span>
              <input className="input" value={name} maxLength={60} placeholder="New layout" aria-label="Name of the new layout" onChange={(e) => setName(e.target.value)} />
            </label>
            <button type="submit" className="sx-btn primary">
              <FilePlus2 /> Create
            </button>
            <button type="button" className="sx-btn" onClick={() => file.current?.click()}>
              <Upload /> Import a layout file…
            </button>
            <input ref={file} type="file" accept="application/json,.json" hidden aria-label="Choose a layout file to import" onChange={(e) => { void onImport(e.target.files?.[0]); e.target.value = ""; }} />
          </form>
        </Row>
      </Group>

      <Group title="Screen sizes" footer={`This screen counts as “${here.label}” (${here.hint}). The choice is kept on this device.`}>
        <Row id="layouts-sizes" stack>
          <div className="lay-sizes">
            {SIZE_CLASSES.map((c) => (
              <div key={c.id} className="lay-size">
                <span className="lay-size-label" aria-hidden>
                  {c.label} <span className="faint">{c.hint}</span>
                </span>
                <Select label={`${c.label} (${c.hint})`} value={st.sizes[c.id] ?? ""} options={sizeOptions} onChange={(v) => setSizeRule(c.id, v || null)} />
              </div>
            ))}
          </div>
        </Row>
      </Group>

      <ConfirmDialog open={del !== null} title={`Delete “${del?.name ?? ""}”?`} confirmLabel="Delete layout" danger onClose={() => setDel(null)} onConfirm={() => { if (del) deleteLayout(del.id); setDel(null); }}>
        <p>This removes the layout from your workspace. You can undo it right after.</p>
      </ConfirmDialog>
    </>
  );
}
