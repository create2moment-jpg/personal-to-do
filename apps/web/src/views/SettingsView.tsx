import { Check, ChevronLeft, ChevronRight, Download, ListRestart, RotateCcw, Search, Upload, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { toast } from "sonner";
import { isAdvancedOpen, setAdvancedOpen, SxContext } from "../components/settings/controls";
import { CATEGORIES, categoryOf, type CategoryId, GROUPS, groupHits, ROWS, resolveSection, rowMeta, searchRows, type SectionId } from "../lib/settingsRegistry";
import { changedIds, resetAllWithUndo, resetRowWithUndo, ROW_STATE, useSnapshot } from "../lib/settingsState";
import { useUi } from "../lib/ui-store";
import { cx } from "../lib/util";
import { useMedia } from "../lib/weekPrefs";
import { exportSettings, importSettingsFile, PANES } from "./settings/panes";

const ROW_ORDER = ROWS.map((r) => r.id).filter((id) => id in ROW_STATE);
const CHANGED_TILE = "#e5484d";

/** A System Settings–style screen: search, "Changed" and the grouped categories on the left; exactly one category on the right. */
export function SettingsView({ section }: { section?: string } = {}) {
  const ui = useUi();
  const wide = useMedia("(min-width: 900px)");
  const target = resolveSection(section);
  const cat: SectionId | null = target?.cat ?? (wide ? "general" : null);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState<{ row: string; n: number } | null>(null);
  const [confirmAll, setConfirmAll] = useState(false);
  const search = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const importRef = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => searchRows(query), [query]);
  const grouped = useMemo(() => groupHits(hits), [hits]);
  const searching = query.trim().length > 0;
  const snap = useSnapshot();
  const changed = useMemo(() => changedIds(snap, ROW_ORDER), [snap]);
  const changedSet = useMemo(() => new Set(changed), [changed]);
  const ctx = useMemo(() => ({ snap, changed: changedSet, reset: (id: string) => resetRowWithUndo(id, rowMeta(id).label, (m, o) => toast(m, o)) }), [snap, changedSet]);

  const open = useCallback(
    (id: SectionId, row?: string) => {
      // a jump belongs to one click: a plain category switch clears the last one
      setJump((j) => (row ? { row, n: (j?.n ?? 0) + 1 } : null));
      ui.navigate("settings", id);
    },
    [ui],
  );

  // "Reset all…" asks twice: the second click within a few seconds does it
  useEffect(() => {
    if (!confirmAll) return;
    const t = window.setTimeout(() => setConfirmAll(false), 4000);
    return () => window.clearTimeout(t);
  }, [confirmAll]);

  // "/" and Ctrl/Cmd+F focus the search field (before the app's own "/" opens the command menu)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLElement && (e.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(e.target.tagName));
      const find = (e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "f";
      const slash = e.key === "/" && !typing && !e.metaKey && !e.ctrlKey && !e.altKey;
      if (!find && !slash) return;
      if (document.querySelector('[role="dialog"]')) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      search.current?.focus();
      search.current?.select();
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, []);

  // narrow screens: Esc on a category goes back to the list
  useEffect(() => {
    if (wide || !cat) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented || document.querySelector('[role="dialog"]')) return;
      if (e.target instanceof HTMLElement && ["INPUT", "SELECT", "TEXTAREA"].includes(e.target.tagName)) return;
      ui.navigate("settings");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [wide, cat, ui]);

  // scroll to a row and flash it: from a search result or from an address like #/settings/lock. A row inside a folded Advanced card opens it first.
  const wanted = jump?.row ?? target?.row;
  const jumpN = jump?.n ?? 0;
  useEffect(() => {
    if (!wanted || !cat) return;
    let tries = 0;
    const t = window.setInterval(() => {
      const el = detail.current?.querySelector<HTMLElement>(`[data-row-id="${wanted}"]`);
      if (!el && ++tries < 25) return; // server-backed sections appear when their data has loaded
      window.clearInterval(t);
      if (!el) return;
      const adv = el.closest<HTMLElement>("[data-advanced]");
      if (adv && !isAdvancedOpen(adv.dataset.advanced!)) setAdvancedOpen(adv.dataset.advanced!, true);
      window.setTimeout(() => {
        el.scrollIntoView({ block: "center", behavior: "auto" });
        el.classList.add("is-found");
        window.setTimeout(() => el.classList.remove("is-found"), 1800); // not tied to this effect: clearing the jump below re-runs it
      }, adv ? 60 : 0);
      setJump(null); // done: later category switches start at the top and nothing flashes again
    }, 80);
    return () => window.clearInterval(t);
  }, [wanted, cat, jumpN]);

  // a new category starts at the top (unless a row is being jumped to)
  const wantedNow = useRef(wanted);
  wantedNow.current = wanted;
  useEffect(() => {
    if (!wantedNow.current) detail.current?.scrollTo({ top: 0 });
  }, [cat]);

  const isChanged = cat === "changed";
  const Pane = cat && !isChanged ? PANES[cat as CategoryId] : null;
  const meta = cat && !isChanged ? categoryOf(cat as CategoryId) : null;
  const Icon = meta?.icon ?? ListRestart;

  return (
    <SxContext.Provider value={ctx}>
      <div className="sx" data-screen={cat ? "detail" : "list"}>
        <aside className="sx-side" aria-label="Settings categories">
          <h2 className="sx-side-title">Settings</h2>
          <div className="sx-search" role="search">
            <Search className="mag" aria-hidden />
            <input
              ref={search}
              type="search"
              aria-label="Search settings"
              placeholder="Search"
              value={query}
              autoComplete="off"
              spellCheck={false}
              onChange={(e) => setQuery(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Escape" && query) {
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }
                if (e.key === "Enter" && hits[0]) open(hits[0].row.cat, hits[0].row.id);
              }}
            />
            {query && (
              <button type="button" className="clear" aria-label="Clear search" onClick={() => { setQuery(""); search.current?.focus(); }}>
                <X />
              </button>
            )}
          </div>
          <div className="sx-nav">
            {searching ? (
              <div className="sx-results" aria-live="polite">
                {grouped.length === 0 && <div className="sx-empty">No settings match “{query.trim()}”.</div>}
                {grouped.map(({ category, hits: hs }) => {
                  const CatIcon = category.icon;
                  return (
                    <section key={category.id} aria-label={category.label}>
                      <h3>
                        <span className="sx-tile" style={{ background: category.tile }}>
                          <CatIcon />
                        </span>
                        {category.label}
                      </h3>
                      {hs.map(({ row }) => (
                        <button key={row.id} type="button" className="sx-result" onClick={() => open(category.id, row.id)}>
                          {row.label}
                          {row.help && <small>{row.help}</small>}
                        </button>
                      ))}
                    </section>
                  );
                })}
              </div>
            ) : (
              <>
                <ul className="sx-cats sx-cats-top">
                  <li>
                    <button type="button" className="sx-cat" aria-current={cat === "changed" ? "page" : undefined} onClick={() => open("changed")}>
                      <span className="sx-tile" style={{ background: CHANGED_TILE }}>
                        <ListRestart />
                      </span>
                      Changed
                      <span className="sx-badge" aria-label={`${changed.length} changed`}>
                        {changed.length}
                      </span>
                      <ChevronRight className="chev" aria-hidden />
                    </button>
                  </li>
                </ul>
                {GROUPS.map((g) => (
                  <section key={g} className="sx-sec" aria-label={g}>
                    <h3 className="sx-sec-title">{g}</h3>
                    <ul className="sx-cats">
                      {CATEGORIES.filter((c) => c.group === g).map((c) => {
                        const CatIcon = c.icon;
                        return (
                          <li key={c.id}>
                            <button type="button" className="sx-cat" aria-current={cat === c.id ? "page" : undefined} onClick={() => open(c.id)}>
                              <span className="sx-tile" style={{ background: c.tile }}>
                                <CatIcon />
                              </span>
                              {c.label}
                              <ChevronRight className="chev" aria-hidden />
                            </button>
                          </li>
                        );
                      })}
                    </ul>
                  </section>
                ))}
              </>
            )}
          </div>
          <div className="sx-side-foot" role="group" aria-label="All settings">
            <button type="button" className="sx-foot-link" onClick={exportSettings}>
              <Download aria-hidden /> Export…
            </button>
            <button type="button" className="sx-foot-link" onClick={() => importRef.current?.click()}>
              <Upload aria-hidden /> Import…
            </button>
            <input ref={importRef} type="file" accept="application/json,.json" hidden aria-label="Choose a settings file to import" onChange={(e) => { void importSettingsFile(e.target.files?.[0]); e.target.value = ""; }} />
            <button
              type="button"
              className={cx("sx-foot-link danger", confirmAll && "confirm")}
              onClick={() => {
                if (!confirmAll) return setConfirmAll(true);
                setConfirmAll(false);
                if (!resetAllWithUndo((m, o) => toast(m, o), ROW_ORDER)) toast("Everything is already at its default");
              }}
            >
              <RotateCcw aria-hidden /> {confirmAll ? "Click again to confirm" : "Reset all…"}
            </button>
          </div>
        </aside>

        <div className="sx-detail" ref={detail} id="settings-detail">
          {(Pane || isChanged) && (
            <div className="sx-inner" key={cat}>
              <header className="sx-head">
                <button type="button" className="sx-back" onClick={() => ui.navigate("settings")}>
                  <ChevronLeft aria-hidden /> Settings
                </button>
                <div className="sx-head-row">
                  <span className="sx-tile big" style={{ background: meta?.tile ?? CHANGED_TILE }}>
                    <Icon />
                  </span>
                  <div>
                    <h1 className="sx-title">{meta?.label ?? "Changed"}</h1>
                    <p className="sx-sub">{meta?.blurb ?? "Every setting that differs from its default, with the way back."}</p>
                  </div>
                </div>
              </header>
              <div className="sx-cols">
                {Pane ? <Pane /> : <ChangedPane ids={changed} onGo={open} />}
              </div>
            </div>
          )}
        </div>
      </div>
    </SxContext.Provider>
  );
}

/** Every setting that differs from its default, by category: what it is now, what the default is, Reset and Go to. */
function ChangedPane({ ids, onGo }: { ids: string[]; onGo: (cat: SectionId, row?: string) => void }) {
  const snap = useSnapshot();
  if (ids.length === 0)
    return (
      <div className="sx-allgood" role="status">
        <Check aria-hidden /> Everything is at its default.
      </div>
    );
  return (
    <>
      {CATEGORIES.map((c) => {
        const rows = ids.map(rowMeta).filter((r) => r.cat === c.id);
        if (!rows.length) return null;
        return (
          <section key={c.id} className="sx-group" aria-label={c.label}>
            <h2 className="sx-group-title">{c.label}</h2>
            <div className="sx-list">
              {rows.map((r) => {
                const st = ROW_STATE[r.id]!;
                return (
                  <div key={r.id} className="sx-row changed-row" data-changed-id={r.id}>
                    <div className="sx-text">
                      <div className="sx-label">
                        <i className="sx-dot" aria-hidden />
                        {r.label}
                      </div>
                      <div className="sx-help">
                        {st.value(snap)} <span className="faint">· default {st.def}</span>
                      </div>
                    </div>
                    <div className="sx-control">
                      <button type="button" className="sx-btn link" onClick={() => onGo(c.id, r.id)}>
                        Show
                      </button>
                      <button type="button" className="sx-btn" aria-label={`Reset ${r.label} to its default`} onClick={() => resetRowWithUndo(r.id, r.label, (m, o) => toast(m, o))}>
                        Reset
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </section>
        );
      })}
    </>
  );
}
