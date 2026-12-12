import { ChevronLeft, ChevronRight, Search, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { CATEGORIES, type CategoryId, categoryOf, groupHits, resolveSection, searchRows } from "../lib/settingsRegistry";
import { useUi } from "../lib/ui-store";
import { cx } from "../lib/util";
import { useMedia } from "../lib/weekPrefs";
import { PANES } from "./settings/panes";

const SUBTITLES: Record<CategoryId, string> = {
  general: "Start-up and moving your preferences between devices.",
  appearance: "Colour, text, shape and motion. Changes apply as you make them and are kept in this browser only.",
  sidebar: "Where the navigation lives, what it lists, and the gadget dock.",
  week: "How the Week view starts. The same options are in the view itself.",
  work: "Time zone, working hours and capacity. Saved to your workspace.",
  notifications: "Reminders while the app is open.",
  gadgets: "The dock on the right of every page.",
  ai: "A model that runs on this computer, if you want one.",
  privacy: "Everything stays on this machine. Lock notes and boards if you share it.",
  backup: "Archives, restores and moving data in from other tools.",
  keyboard: "Every action is reachable from the keyboard.",
  about: "Version, data location and documentation.",
};

/** A System Settings–style screen: categories and search on the left, grouped inset lists on the right. */
export function SettingsView({ section }: { section?: string } = {}) {
  const ui = useUi();
  const wide = useMedia("(min-width: 900px)");
  const target = resolveSection(section);
  const cat: CategoryId | null = target?.cat ?? (wide ? "general" : null);
  const [query, setQuery] = useState("");
  const [jump, setJump] = useState<{ row: string; n: number } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  const detail = useRef<HTMLDivElement>(null);
  const hits = useMemo(() => searchRows(query), [query]);
  const grouped = useMemo(() => groupHits(hits), [hits]);
  const searching = query.trim().length > 0;

  const open = useCallback((id: CategoryId, row?: string) => {
    // a jump belongs to one click: a plain category switch clears the last one
    setJump((j) => (row ? { row, n: (j?.n ?? 0) + 1 } : null));
    ui.navigate("settings", id);
  }, [ui]);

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

  // scroll to a row and flash it: from a search result or from an address like #/settings/lock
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
      el.scrollIntoView({ block: "center", behavior: "auto" });
      el.classList.add("is-found");
      window.setTimeout(() => el.classList.remove("is-found"), 1800); // not tied to this effect: clearing the jump below re-runs it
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

  const Pane = cat ? PANES[cat] : null;
  const meta = cat ? categoryOf(cat) : null;

  return (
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
        {searching ? (
          <div className="sx-results" aria-live="polite">
            {grouped.length === 0 && <div className="sx-empty">No settings match “{query.trim()}”.</div>}
            {grouped.map(({ category, hits: hs }) => {
              const Icon = category.icon;
              return (
                <section key={category.id} aria-label={category.label}>
                  <h3>
                    <span className="sx-tile" style={{ background: category.tile }}>
                      <Icon />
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
          <ul className="sx-cats">
            {CATEGORIES.map((c) => {
              const Icon = c.icon;
              return (
                <li key={c.id}>
                  <button type="button" className="sx-cat" aria-current={cat === c.id ? "page" : undefined} onClick={() => open(c.id)}>
                    <span className="sx-tile" style={{ background: c.tile }}>
                      <Icon />
                    </span>
                    {c.label}
                    <ChevronRight className="chev" aria-hidden />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </aside>

      <div className="sx-detail" ref={detail} id="settings-detail">
        {Pane && meta && (
          <div className={cx("sx-inner")} key={cat}>
            <header className="sx-head">
              <button type="button" className="sx-back" onClick={() => ui.navigate("settings")}>
                <ChevronLeft aria-hidden /> Settings
              </button>
              <h1 className="sx-title">{meta.label}</h1>
              <p className="sx-sub">{SUBTITLES[meta.id]}</p>
            </header>
            <Pane />
          </div>
        )}
      </div>
    </div>
  );
}
