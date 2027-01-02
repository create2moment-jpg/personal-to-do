import { keyLabel, useKeymap } from "../lib/keymap";
import { motion } from "framer-motion";
import { isSubtask } from "../lib/types";
import { ArrowDown, ArrowUp, Eye, EyeOff, FlaskConical, GripVertical, Lock as LockIcon, PanelLeftClose, PanelLeftOpen, Pin, PinOff, Plus, RefreshCw, Search, Zap } from "lucide-react";
import { SETTINGS_ITEM, type NavItem } from "../lib/nav";
import { moveNavItem, reorderNavItem, resolveNav, toggleNavHidden, useNavPrefs } from "../lib/navPrefs";
import { useEditing } from "../lib/layoutStore";
import { SortableList, useSortableRow } from "./SortableEdit";
import { CATALOG } from "../lib/layoutCatalog";
import type { SidebarMode } from "../lib/theme";
import { useState } from "react";
import { type DropTarget, dropProps } from "../lib/drop";
import { useHealth, useRenewals, useTaskCount, useToday, useUpdateStatus } from "../lib/queries";
import { dueNow } from "../lib/renewals";
import { toggleLeftSide } from "../lib/sideFolds";
import { askForCheck } from "../lib/updateRun";
import { useUi, type ViewId } from "../lib/ui-store";
import { MOD } from "../lib/platform";
import { cx, isoDay } from "../lib/util";
import { LockIndicator } from "./Lock";
import { VaultIndicator } from "./vault/VaultClip";
import { Kbd, spring } from "./primitives";

const DROP_TARGETS: Partial<Record<ViewId, DropTarget>> = { today: "today", backlog: "backlog", sprint: "sprint", book: "book" };

interface SidebarProps {
  view: ViewId;
  /** What the sidebar is doing right now (a pinned "Show on hover" sidebar counts as "always"). */
  mode: SidebarMode | "hover";
  /** The setting is "Show on hover", pinned or not: it decides whether the pin button is offered. */
  hoverMode: boolean;
  pinned: boolean;
  onTogglePin: () => void;
  counts: boolean;
}

/** The tooltip of a page: its name, and the owner's key for it. */
const tipOf = (n: NavItem) => (keyLabel(`go.${n.id}`) ? `${n.label} · ${keyLabel(`go.${n.id}`)}` : n.label);

export function Sidebar({ view, mode, hoverMode, pinned, onTogglePin, counts: showCounts }: SidebarProps) {
  useKeymap(); // the tooltips show the owner's keys
  const [navPrefs, setNav] = useNavPrefs();
  const editing = useEditing();
  const rail = mode === "icons";
  const [tip, setTip] = useState<{ label: string; top: number; left: number } | null>(null);
  const showTip = (label: string, el: HTMLElement) => {
    if (!rail) return;
    const r = el.getBoundingClientRect();
    setTip({ label, top: r.top + r.height / 2, left: r.right + 8 });
  };
  const ui = useUi();
  const [over, setOver] = useState<string | null>(null);
  const health = useHealth();
  const today = useToday(isoDay());
  const backlog = useTaskCount({ status: "backlog", plannable: true }); // the true total, not a page

  const updates = useUpdateStatus(); // from the last look: only pressing the button goes to the network
  const updateReady = !!updates.data && !updates.data.problem && (updates.data.new_count > 0 || updates.data.stale);
  const updateLabel = updateReady ? "Update ready" : "Updates";
  const updateTip = updateReady ? "See what is new and update" : "Look for a new version";

  const foldTip = [rail ? "Unfold the sidebar" : "Fold to icons only", keyLabel("app.sidebar")].filter(Boolean).join(" · ");

  const renewals = useRenewals();
  const counts: Partial<Record<ViewId, number>> = {
    today: today.data?.tasks.filter((t) => !isSubtask(t) && t.status !== "done").length,
    backlog: backlog.data,
    renewals: dueNow(renewals.data ?? []).length,
  };

  /** Edit layout: every tab, hidden ones dimmed, draggable; the arrows (shown on hover and focus) are the keyboard's way to move it. */
  const editItem = (n: NavItem, first: boolean, last: boolean) => (
    <NavEditRow
      key={n.id}
      n={n}
      first={first}
      last={last}
      hidden={navPrefs.hidden.includes(n.id)}
      pinned={CATALOG.pinnedTabs.includes(n.id)}
      onUp={() => setNav(moveNavItem(navPrefs, n.id, -1))}
      onDown={() => setNav(moveNavItem(navPrefs, n.id, 1))}
      onToggle={() => setNav(toggleNavHidden(navPrefs, n.id))}
    />
  );

  const item = (n: NavItem) => {
    const active = n.id === view;
    const Icon = n.icon;
    const target = DROP_TARGETS[n.id];
    return (
      <a
        key={n.id}
        href={`#/${n.id}`}
        draggable={false}
        {...(target ? dropProps(target, (o) => setOver(o ? n.id : null), (pageId) => pageId && ui.navigate("book", pageId)) : {})}
        className={cx("nav-item", active && "active", n.phase && "later", over === n.id && "drop-over")}
        title={rail ? undefined : n.phase ? `Coming in ${n.phase}` : tipOf(n)}
        aria-label={rail ? n.label : undefined}
        aria-current={active ? "page" : undefined}
        onMouseEnter={(e) => showTip(tipOf(n), e.currentTarget)}
        onFocus={(e) => showTip(tipOf(n), e.currentTarget)}
        onMouseLeave={() => setTip(null)}
        onBlur={() => setTip(null)}
      >
        {active && <motion.span layoutId="nav-active" className="active-bg" transition={spring} />}
        <Icon />
        <span className="label">{n.label}</span>
        {n.phase ? <span className="soon">Soon</span> : showCounts && counts[n.id] ? <span className="count" aria-label={rail ? `${counts[n.id]} open` : undefined}>{counts[n.id]}</span> : null}
      </a>
    );
  };

  return (
    <nav className="sidebar" id="primary-nav" aria-label="Primary" data-mode={mode}>
      <div className="workspace">
        <div className="logo">
          <Zap strokeWidth={2.4} />
        </div>
        <div className="workspace-text">
          <div className="workspace-name">
            Personal OS
            {health.data && (
              <span className="workspace-version" title={`Version ${health.data.version}${health.data.build ? ` (${health.data.build.slice(0, 7)})` : ""}`}>
                v{health.data.version}
              </span>
            )}
          </div>
          <div className="workspace-sub">{health.data?.demo ? "Demo workspace" : "Local · private"}</div>
        </div>
        {hoverMode && (
          <button type="button" className="btn icon sm ghost sb-pin" aria-pressed={pinned} aria-label={pinned ? "Unpin sidebar" : "Pin sidebar open"} title={`${pinned ? "Unpin" : "Pin"} the sidebar · [`} onClick={onTogglePin}>
            {pinned ? <PinOff /> : <Pin />}
          </button>
        )}
        {!hoverMode && !editing && (
          <button type="button" className="btn icon sm side-fold" aria-expanded={!rail} aria-controls="primary-nav" aria-label={rail ? "Unfold the sidebar" : "Fold the sidebar"} title={rail ? undefined : foldTip} onClick={() => (setTip(null), toggleLeftSide())} onMouseEnter={(e) => showTip(foldTip, e.currentTarget)} onFocus={(e) => showTip(foldTip, e.currentTarget)} onMouseLeave={() => setTip(null)} onBlur={() => setTip(null)}>
            {rail ? <PanelLeftOpen /> : <PanelLeftClose />}
          </button>
        )}
      </div>

      <button className="search-trigger" onClick={ui.openPalette} aria-label={rail ? "Search or jump to…" : undefined} onMouseEnter={(e) => showTip(`Search · ${MOD}K`, e.currentTarget)} onMouseLeave={() => setTip(null)} onFocus={(e) => showTip(`Search · ${MOD}K`, e.currentTarget)} onBlur={() => setTip(null)}>
        <Search />
        <span className="label">Search or jump to…</span>
        {keyLabel("app.palette") && <Kbd>{keyLabel("app.palette").replace(`${MOD} `, MOD)}</Kbd>}
      </button>

      <div className="nav-groups">
        {resolveNav(navPrefs, editing).map((g) => (
          <div key={g.label} className="nav-group">
            <div className="section-label">{g.label}</div>
            {editing ? (
              <SortableList ids={g.items.map((n) => n.id)} onMove={(id, to) => setNav(reorderNavItem(navPrefs, id, to))}>
                {g.items.map((n, i) => editItem(n, i === 0, i === g.items.length - 1))}
              </SortableList>
            ) : (
              g.items.map((n) => item(n))
            )}
          </div>
        ))}
      </div>

      <div className="sidebar-foot">
        <LockIndicator />
        {view !== "vault" && <VaultIndicator />}
        {health.data?.demo && (
          <div className="demo-badge" title="Synthetic data created with `ppos demo`">
            <FlaskConical /> <span>Demo data — nothing here is real</span>
          </div>
        )}
        {updates.data && (
          <button
            type="button"
            className={cx("nav-item nav-updates", updateReady && "ready")}
            title={rail ? undefined : updateTip}
            aria-label={rail ? updateLabel : undefined}
            onClick={() => (askForCheck(), ui.navigate("settings", "about-update"))}
            onMouseEnter={(e) => showTip(updateTip, e.currentTarget)}
            onFocus={(e) => showTip(updateTip, e.currentTarget)}
            onMouseLeave={() => setTip(null)}
            onBlur={() => setTip(null)}
          >
            <RefreshCw />
            <span className="label">{updateLabel}</span>
          </button>
        )}
        {item(SETTINGS_ITEM)}
        <button className="btn primary capture-cta" onClick={() => ui.openCapture()} aria-label={rail ? "New capture" : undefined} onMouseEnter={(e) => showTip("New capture · C", e.currentTarget)} onMouseLeave={() => setTip(null)} onFocus={(e) => showTip("New capture · C", e.currentTarget)} onBlur={() => setTip(null)}>
          <Plus /> <span>New capture</span> {keyLabel("app.capture") && <Kbd>{keyLabel("app.capture")}</Kbd>}
        </button>
      </div>
      {tip && (
        <div className="rail-tip" role="tooltip" style={{ top: tip.top, left: tip.left }}>
          {tip.label}
        </div>
      )}
    </nav>
  );
}

function NavEditRow({ n, first, last, hidden, pinned, onUp, onDown, onToggle }: { n: NavItem; first: boolean; last: boolean; hidden: boolean; pinned: boolean; onUp: () => void; onDown: () => void; onToggle: () => void }) {
  const row = useSortableRow(n.id);
  const Icon = n.icon;
  return (
    <div ref={row.ref} style={row.style} className={cx("nav-item nav-edit", hidden && "off", row.dragging && "dragging")} {...row.handle}>
      <GripVertical className="nav-edit-grip" aria-hidden />
      <Icon />
      <span className="label">{n.label}</span>
      <span className="nav-edit-actions">
        <span className="nav-edit-move">
          <button type="button" className="nav-edit-btn" aria-label={`Move ${n.label} up`} disabled={first} onClick={onUp}>
            <ArrowUp />
          </button>
          <button type="button" className="nav-edit-btn" aria-label={`Move ${n.label} down`} disabled={last} onClick={onDown}>
            <ArrowDown />
          </button>
        </span>
        <button
          type="button"
          className="nav-edit-btn"
          role="switch"
          aria-checked={!hidden}
          aria-label={`Show ${n.label} in the sidebar`}
          disabled={pinned}
          title={pinned ? `${n.label} always stays in the sidebar` : hidden ? "Hidden: click to show" : "Shown: click to hide"}
          onClick={onToggle}
        >
          {pinned ? <LockIcon /> : hidden ? <EyeOff /> : <Eye />}
        </button>
      </span>
    </div>
  );
}
