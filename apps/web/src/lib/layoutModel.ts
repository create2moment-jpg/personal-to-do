import { CATALOG, type Catalog, type WidgetSpec } from "./layoutCatalog";
import { clampGridRem, clampTray, DEFAULT_DAY_WEIGHTS, DEFAULT_ROWS, sanitizeDayWeights, sanitizeRows, TRAY_REM, type RowWeights } from "./weekModel";

/**
 * Screen layouts as data. One layout is one versioned JSON document: which sidebar tabs show and in what order, what the right
 * panel holds, where the widgets of a page sit on the grid, and how big the Week view's lanes are. Everything here is pure
 * (no React, no storage): types, defaults, validation, upgrade between schema versions, and the grid arithmetic.
 *
 * Rules the rest of the app relies on:
 *  - A document is never "fixed" by throwing parts away: ids this version does not know (tabs, gadgets, widgets, pages,
 *    whole top-level fields from a newer version) are kept and ignored.
 *  - Things added to the app later (a tab, a gadget, a widget) appear on their own in every layout, in a sensible place.
 *  - Today and Settings can never be hidden.
 */

export const LAYOUT_SCHEMA = 1;
export const COLS = 12;
/** Heights and vertical positions move in steps of this many rows when dragged. */
export const ROW_SNAP = 2;
export const MAX_ROWS = 400;

export type SidebarMode = "always" | "hover" | "icons";
export type DockMode = "shown" | "hover" | "hidden";
export const SIDEBAR_MODES: SidebarMode[] = ["always", "hover", "icons"];
export const DOCK_MODES: DockMode[] = ["shown", "hover", "hidden"];
/** Same five ids as the Week view's Topics segments (a test keeps them equal). */
export const WEEK_SEGMENTS = ["new", "sprint", "in_progress", "blocked", "done"] as const;
export type WeekSegment = (typeof WEEK_SEGMENTS)[number];

export interface Placement {
  id: string;
  x: number;
  y: number;
  w: number;
  /** Height in row steps. For a widget that fits its content this is the last known height (an estimate until measured). */
  h: number;
  hidden: boolean;
  /** The height follows the content instead of being fixed. */
  fit: boolean;
}

export interface WeekSizes {
  laneRows: RowWeights;
  dayWeights: number[];
  trayRem: number;
  gridRem: number | null;
  segmentsOff: WeekSegment[];
  panelHidden: boolean;
}

export interface Layout {
  schema: number;
  id: string;
  name: string;
  /** The standard layout this one started as (null for one made from scratch or imported). */
  base: string | null;
  /** Counts saves; two windows editing the same layout notice each other through it. */
  rev: number;
  updatedAt: string;
  sidebar: { mode: SidebarMode; order: string[]; hidden: string[] };
  rightPanel: { mode: DockMode; widgets: { id: string; hidden: boolean }[]; collapsed: Record<string, boolean> };
  pages: Record<string, { widgets: Placement[] }>;
  week: WeekSizes;
  /** Fields of a newer version this one does not know: kept as they were. */
  extra?: Record<string, unknown>;
}

export interface LayoutsDoc {
  schema: number;
  own: Layout[];
  /** The workspace default: used on a device that has not chosen another. */
  defaultId: string;
  /** Entries that could not be read: written back untouched. */
  unreadable?: unknown[];
}

export const STANDARD_IDS = ["balanced", "focus", "wide"] as const;
export type StandardId = (typeof STANDARD_IDS)[number];
export const isStandardId = (id: string): boolean => (STANDARD_IDS as readonly string[]).includes(id);

/* ------------------------------------------------------------------ small helpers */

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const int = (v: unknown, lo: number, hi: number, fallback: number): number => {
  const n = typeof v === "number" && Number.isFinite(v) ? Math.round(v) : fallback;
  return Math.min(hi, Math.max(lo, n));
};
const strings = (v: unknown, max = 200): string[] => (Array.isArray(v) ? [...new Set(v.filter((x): x is string => typeof x === "string" && x.length > 0 && x.length <= 80))].slice(0, max) : []);
const oneOf = <T extends string>(v: unknown, allowed: readonly T[], fallback: T): T => (allowed.includes(v as T) ? (v as T) : fallback);
export const clone = <T,>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

export function newLayoutId(): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `u${r.slice(0, 10)}`;
}

/** "Name", "Name (2)", "Name (3)"... : the first one not taken. */
export function uniqueName(name: string, taken: readonly string[]): string {
  const base = name.trim().slice(0, 60) || "Layout";
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  for (let i = 2; i < 500; i++) {
    const c = `${base} (${i})`;
    if (!used.has(c.toLowerCase())) return c;
  }
  return `${base} ${Date.now()}`;
}

/* ------------------------------------------------------------------ the grid */

export type HeightOf = (p: Placement) => number;
const ownHeight: HeightOf = (p) => p.h;
export const rectOf = (p: Placement, hOf: HeightOf = ownHeight) => ({ x: p.x, y: p.y, w: p.w, h: hOf(p) });
const overlapX = (a: { x: number; w: number }, b: { x: number; w: number }) => a.x < b.x + b.w && b.x < a.x + a.w;
const overlapRect = (a: { x: number; y: number; w: number; h: number }, b: { x: number; y: number; w: number; h: number }) => overlapX(a, b) && a.y < b.y + b.h && b.y < a.y + a.h;

const byReading = (a: Placement, b: Placement) => a.y - b.y || a.x - b.x || (a.id < b.id ? -1 : 1);

/** Visible widgets only, in reading order (top to bottom, left to right). */
export const readingOrder = (ws: readonly Placement[]): Placement[] => ws.filter((w) => !w.hidden).sort(byReading);

/**
 * Gravity: every visible widget sinks to the highest row where it touches nothing already placed, taken in reading order.
 * Zero-height widgets (a fitted widget with nothing to show) take no room. Hidden widgets are returned untouched.
 */
export function compact(ws: readonly Placement[], hOf: HeightOf = ownHeight): Placement[] {
  const placed: Placement[] = [];
  const out = new Map<string, Placement>();
  for (const w of [...ws].filter((x) => !x.hidden).sort(byReading)) {
    const h = hOf(w);
    let y = 0;
    for (const p of placed) if (overlapX(p, w)) y = Math.max(y, p.y + hOf(p));
    if (h <= 0) y = Math.min(y, w.y);
    const q = { ...w, y };
    placed.push(q);
    out.set(w.id, q);
  }
  return ws.map((w) => out.get(w.id) ?? w);
}

/** True when two visible widgets share a cell. */
export function hasOverlap(ws: readonly Placement[], hOf: HeightOf = ownHeight): boolean {
  const v = ws.filter((w) => !w.hidden && hOf(w) > 0);
  for (let i = 0; i < v.length; i++) for (let j = i + 1; j < v.length; j++) if (overlapRect(rectOf(v[i]!, hOf), rectOf(v[j]!, hOf))) return true;
  return false;
}

/** The first free row under everything. */
export function bottomOf(ws: readonly Placement[], hOf: HeightOf = ownHeight): number {
  return ws.filter((w) => !w.hidden).reduce((m, w) => Math.max(m, w.y + hOf(w)), 0);
}

/**
 * Put widget `id` at a new place and size; whatever it lands on is pushed below it, then everything settles upward.
 * The moved widget is ordered by where it was dropped, so it wins ties against the widgets it landed on.
 */
export function placeAt(ws: readonly Placement[], id: string, to: Partial<Pick<Placement, "x" | "y" | "w" | "h">>, spec?: Pick<WidgetSpec, "minW" | "minH">, hOf: HeightOf = ownHeight): Placement[] {
  const cur = ws.find((w) => w.id === id);
  if (!cur) return [...ws];
  const w = int(to.w ?? cur.w, spec?.minW ?? 1, COLS, cur.w);
  const x = int(to.x ?? cur.x, 0, COLS - w, cur.x);
  const y = int(to.y ?? cur.y, 0, MAX_ROWS, cur.y);
  const h = int(to.h ?? hOf(cur), spec?.minH ?? 1, MAX_ROWS, cur.h);
  const moved: Placement = { ...cur, x, y, w, h };
  const height: HeightOf = (p) => (p.id === id ? moved.h : hOf(p));
  // the moved widget stays where it was dropped; every other widget (in reading order) sinks to the first row where it touches nothing
  const fixed: Placement[] = [moved];
  for (const o of ws.filter((p) => p.id !== id && !p.hidden).sort(byReading)) {
    const oh = Math.max(1, height(o));
    let oy = 0;
    while (oy < MAX_ROWS && fixed.some((q) => overlapRect({ x: o.x, y: oy, w: o.w, h: oh }, { x: q.x, y: q.y, w: q.w, h: Math.max(1, height(q)) }))) oy++;
    if (height(o) <= 0) oy = Math.min(oy, o.y);
    fixed.push({ ...o, y: oy });
  }
  // then the dropped widget settles upward too, into the first free spot at or above where it was dropped
  const settled = new Map(compact(fixed, height).map((p) => [p.id, p]));
  return ws.map((p) => settled.get(p.id) ?? p);
}

export function hideWidget(ws: readonly Placement[], id: string, hOf: HeightOf = ownHeight): Placement[] {
  return compact(
    ws.map((w) => (w.id === id ? { ...w, hidden: true } : w)),
    hOf,
  );
}

/** Show a hidden widget (or add a missing one) at the bottom, as wide as it likes to be. */
export function showWidget(ws: readonly Placement[], spec: WidgetSpec, hOf: HeightOf = ownHeight): Placement[] {
  const cur = ws.find((w) => w.id === spec.id);
  const base: Placement = cur ?? { id: spec.id, x: 0, y: 0, w: spec.defW, h: spec.defH, hidden: false, fit: spec.defFit };
  const w = Math.min(COLS, Math.max(spec.minW, cur ? cur.w : spec.defW));
  const placed: Placement = { ...base, hidden: false, w, x: Math.min(base.x, COLS - w), y: bottomOf(ws, hOf) };
  return compact(cur ? ws.map((p) => (p.id === spec.id ? placed : p)) : [...ws, placed], hOf);
}

/**
 * The arrangement for a narrower grid, derived from the wide one by reading order: widths are halved (or quartered), widgets that
 * sat side by side stay side by side where they fit, the rest wrap. One column is simply the reading order, full width.
 */
export function arrangeForCols(ws: readonly Placement[], cols: number, hOf: HeightOf = ownHeight): Placement[] {
  if (cols >= COLS) return compact(ws, hOf);
  const order = readingOrder(ws);
  const scale = cols / COLS;
  const out: Placement[] = [];
  let x = 0;
  let rowTop = 0;
  let rowH = 0;
  let prev: Placement | null = null;
  for (const w of order) {
    const h = hOf(w);
    if (cols === 1) {
      out.push({ ...w, x: 0, w: 1, y: rowTop });
      rowTop += h;
      continue;
    }
    let nw = Math.min(cols, Math.max(1, Math.round(w.w * scale)));
    const beside = prev !== null && overlapRowSpan(prev, w, hOf);
    if (x > 0 && x + nw > cols) {
      const left = cols - x;
      if (beside && left >= 1) nw = left; // it was next to the previous one: squeeze in
      else {
        rowTop += rowH;
        x = 0;
        rowH = 0;
      }
    }
    out.push({ ...w, x, w: nw, y: rowTop });
    rowH = Math.max(rowH, h);
    x += nw;
    if (x >= cols) {
      rowTop += rowH;
      x = 0;
      rowH = 0;
    }
    prev = w;
  }
  const byId = new Map(out.map((p) => [p.id, p]));
  return compact(
    ws.map((w) => byId.get(w.id) ?? w),
    hOf,
  );
}

function overlapRowSpan(a: Placement, b: Placement, hOf: HeightOf): boolean {
  return a.y < b.y + hOf(b) && b.y < a.y + hOf(a);
}

/* ------------------------------------------------------------------ defaults and normalising */

export const DEFAULT_WEEK: WeekSizes = { laneRows: DEFAULT_ROWS, dayWeights: [...DEFAULT_DAY_WEIGHTS], trayRem: TRAY_REM.def, gridRem: null, segmentsOff: [], panelHidden: false };

export function normalizeWeek(v: unknown): WeekSizes {
  const o = isObj(v) ? v : {};
  return {
    laneRows: sanitizeRows(o.laneRows),
    dayWeights: sanitizeDayWeights(o.dayWeights),
    trayRem: clampTray(o.trayRem),
    gridRem: clampGridRem(o.gridRem),
    segmentsOff: WEEK_SEGMENTS.filter((s) => Array.isArray(o.segmentsOff) && (o.segmentsOff as unknown[]).includes(s)).slice(0, WEEK_SEGMENTS.length - 1),
    panelHidden: o.panelHidden === true,
  };
}

function normalizePlacement(raw: unknown, spec?: WidgetSpec): Placement | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > 80) return null;
  const minW = spec?.minW ?? 1;
  const w = int(raw.w, minW, COLS, spec?.defW ?? 4);
  return {
    id: raw.id,
    x: int(raw.x, 0, COLS - w, 0),
    y: int(raw.y, 0, MAX_ROWS, 0),
    w,
    h: int(raw.h, spec?.minH ?? 1, MAX_ROWS, spec?.defH ?? 8),
    hidden: raw.hidden === true,
    fit: typeof raw.fit === "boolean" ? raw.fit : (spec?.defFit ?? false),
  };
}

/** The widgets of one page: known ones checked, unknown ones kept (and ignored), missing ones added at the bottom, overlaps settled. */
export function normalizeWidgets(raw: unknown, specs: readonly WidgetSpec[]): Placement[] {
  const seen = new Set<string>();
  const list: Placement[] = [];
  for (const r of Array.isArray(raw) ? raw : []) {
    const id = isObj(r) && typeof r.id === "string" ? r.id : "";
    const p = normalizePlacement(r, specs.find((s) => s.id === id));
    if (p && !seen.has(p.id)) {
      seen.add(p.id);
      list.push(p);
    }
  }
  let out = list;
  for (const spec of specs) if (!seen.has(spec.id)) out = showWidget(out, spec);
  const known = out.filter((p) => specs.some((s) => s.id === p.id));
  const unknown = out.filter((p) => !specs.some((s) => s.id === p.id));
  // only what this version can draw takes part in settling; unknown ones stay where they were put (they are not drawn)
  const settled = new Map(compact(known).map((p) => [p.id, p]));
  return [...known.map((p) => settled.get(p.id)!), ...unknown];
}

export function normalizeLayout(raw: unknown, catalog: Catalog = CATALOG): Layout | null {
  if (!isObj(raw) || typeof raw.id !== "string" || !raw.id || raw.id.length > 64) return null;
  const known = new Set(["schema", "id", "name", "base", "rev", "updatedAt", "sidebar", "rightPanel", "pages", "week", "extra"]);
  const extra: Record<string, unknown> = isObj(raw.extra) ? { ...raw.extra } : {};
  for (const k of Object.keys(raw)) if (!known.has(k)) extra[k] = raw[k];
  const sb = isObj(raw.sidebar) ? raw.sidebar : {};
  const rp = isObj(raw.rightPanel) ? raw.rightPanel : {};
  const order = strings(sb.order);
  const hidden = strings(sb.hidden).filter((id) => !catalog.pinnedTabs.includes(id));
  // gadgets: stored order first (unknown kept), then the ones added since, hidden when they start off
  const stored: { id: string; hidden: boolean }[] = [];
  for (const g of Array.isArray(rp.widgets) ? rp.widgets : []) {
    if (isObj(g) && typeof g.id === "string" && g.id && !stored.some((s) => s.id === g.id)) stored.push({ id: g.id, hidden: g.hidden === true });
  }
  for (const g of catalog.gadgets) if (!stored.some((s) => s.id === g.id)) stored.push({ id: g.id, hidden: g.off === true });
  const collapsed: Record<string, boolean> = {};
  if (isObj(rp.collapsed)) for (const [k, v] of Object.entries(rp.collapsed)) if (typeof v === "boolean" && k.length <= 40) collapsed[k] = v;
  const pages: Layout["pages"] = {};
  const rawPages = isObj(raw.pages) ? raw.pages : {};
  for (const key of new Set([...Object.keys(catalog.pages), ...Object.keys(rawPages)])) {
    const rawPage = rawPages[key];
    pages[key] = { widgets: normalizeWidgets(isObj(rawPage) ? rawPage.widgets : [], catalog.pages[key] ?? []) };
  }
  const layout: Layout = {
    schema: typeof raw.schema === "number" && raw.schema >= 1 ? Math.floor(raw.schema) : LAYOUT_SCHEMA,
    id: raw.id,
    name: typeof raw.name === "string" && raw.name.trim() ? raw.name.trim().slice(0, 60) : "Layout",
    base: typeof raw.base === "string" ? raw.base : null,
    rev: int(raw.rev, 0, 1_000_000_000, 0),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : "",
    sidebar: { mode: oneOf(sb.mode, SIDEBAR_MODES, "always"), order, hidden },
    rightPanel: { mode: oneOf(rp.mode, DOCK_MODES, "shown"), widgets: stored, collapsed },
    pages,
    week: normalizeWeek(raw.week),
  };
  if (Object.keys(extra).length) layout.extra = extra;
  return upgradeLayout(layout);
}

/** Steps from one schema version to the next. A document of a newer version than this app is left as it is. */
const UPGRADES: Record<number, (l: Layout) => Layout> = {};

export function upgradeLayout(l: Layout): Layout {
  let cur = l;
  while (cur.schema < LAYOUT_SCHEMA) {
    const step = UPGRADES[cur.schema];
    cur = { ...(step ? step(cur) : cur), schema: cur.schema + 1 };
  }
  return cur;
}

export interface ParsedDoc {
  doc: LayoutsDoc;
  /** Set when the stored document could not be read at all: show Balanced, say so, never write over it. */
  problem: string | null;
}

export const EMPTY_DOC: LayoutsDoc = { schema: LAYOUT_SCHEMA, own: [], defaultId: "balanced" };

export function parseLayoutsDoc(raw: unknown, catalog: Catalog = CATALOG): ParsedDoc {
  if (raw === undefined || raw === null || (isObj(raw) && Object.keys(raw).length === 0)) return { doc: EMPTY_DOC, problem: null };
  if (!isObj(raw) || !Array.isArray(raw.own ?? [])) return { doc: EMPTY_DOC, problem: "The saved layouts could not be read, so Balanced is shown. Nothing was changed or removed." };
  const own: Layout[] = [];
  const unreadable: unknown[] = [];
  for (const r of (raw.own as unknown[] | undefined) ?? []) {
    const l = normalizeLayout(r, catalog);
    if (l && !isStandardId(l.id) && !own.some((o) => o.id === l.id)) own.push(l);
    else unreadable.push(r);
  }
  const doc: LayoutsDoc = {
    schema: typeof raw.schema === "number" ? Math.max(1, Math.floor(raw.schema)) : LAYOUT_SCHEMA,
    own,
    defaultId: typeof raw.defaultId === "string" && raw.defaultId ? raw.defaultId : "balanced",
  };
  if (unreadable.length) doc.unreadable = unreadable;
  return { doc, problem: null };
}

/* ------------------------------------------------------------------ the first run after the update */

/** What the old per-device preferences said, as the app read them. */
export interface LegacyPrefs {
  nav: { order: string[]; hidden: string[] };
  gadgets: { order: string[]; hidden: string[]; collapsed: Record<string, boolean> };
  sidebarMode: SidebarMode;
  dockMode: DockMode;
  week: Partial<WeekSizes>;
}

/** A layout holding exactly what the old preferences said. */
export function layoutFromLegacy(legacy: LegacyPrefs, base: Layout, name: string, id: string, now: string, catalog: Catalog = CATALOG): Layout {
  const order = strings(legacy.gadgets.order);
  const hiddenG = new Set(strings(legacy.gadgets.hidden));
  const widgets: { id: string; hidden: boolean }[] = [];
  for (const id2 of order) if (!widgets.some((w) => w.id === id2)) widgets.push({ id: id2, hidden: hiddenG.has(id2) });
  // gadgets the old list did not mention appear at the end, hidden when they start off
  for (const g of catalog.gadgets) if (!widgets.some((w) => w.id === g.id)) widgets.push({ id: g.id, hidden: g.off === true });
  const l: Layout = {
    ...clone(base),
    id,
    name,
    base: base.base ?? base.id,
    rev: 1,
    updatedAt: now,
    sidebar: { mode: legacy.sidebarMode, order: strings(legacy.nav.order), hidden: strings(legacy.nav.hidden).filter((t) => !catalog.pinnedTabs.includes(t)) },
    rightPanel: { mode: legacy.dockMode, widgets, collapsed: { ...legacy.gadgets.collapsed } },
    week: normalizeWeek({ ...DEFAULT_WEEK, ...legacy.week }),
  };
  return l;
}

/** Did anyone change the sidebar, gadget, panel or Week size preferences from their defaults? Then they become "My layout". */
export function legacyIsCustomised(legacy: LegacyPrefs, catalog: Catalog = CATALOG): boolean {
  const defaultOrder = catalog.gadgets.map((g) => g.id);
  const defaultHidden = catalog.gadgets.filter((g) => g.off).map((g) => g.id);
  const sameSet = (a: string[], b: string[]) => a.length === b.length && a.every((x) => b.includes(x));
  const gOrder = legacy.gadgets.order.length ? legacy.gadgets.order : defaultOrder;
  const w = normalizeWeek({ ...DEFAULT_WEEK, ...legacy.week });
  return (
    legacy.nav.order.length > 0 ||
    legacy.nav.hidden.length > 0 ||
    legacy.sidebarMode !== "always" ||
    legacy.dockMode !== "shown" ||
    JSON.stringify(gOrder) !== JSON.stringify(defaultOrder) ||
    !sameSet(legacy.gadgets.hidden, defaultHidden) ||
    Object.values(legacy.gadgets.collapsed).length > 0 ||
    JSON.stringify(w) !== JSON.stringify(DEFAULT_WEEK)
  );
}

/* ------------------------------------------------------------------ whole-layout helpers */

/** Every id the layout asks for that this version cannot draw (kept in the document, ignored on screen). */
export function unknownIds(l: Layout, catalog: Catalog = CATALOG): string[] {
  const out: string[] = [];
  for (const t of [...l.sidebar.order, ...l.sidebar.hidden]) if (!catalog.tabs.includes(t) && !out.includes(t)) out.push(t);
  for (const g of l.rightPanel.widgets) if (!catalog.gadgets.some((c) => c.id === g.id) && !out.includes(g.id)) out.push(g.id);
  for (const [page, p] of Object.entries(l.pages)) for (const w of p.widgets) if (!(catalog.pages[page] ?? []).some((s) => s.id === w.id) && !out.includes(w.id)) out.push(w.id);
  return out;
}

export function touch(l: Layout, now: string): Layout {
  return { ...l, rev: l.rev + 1, updatedAt: now };
}

/** The same layout, ignoring bookkeeping (rev, time): is there anything to save? */
export function sameContent(a: Layout, b: Layout): boolean {
  const strip = (l: Layout) => JSON.stringify({ ...l, rev: 0, updatedAt: "", name: l.name });
  return strip(a) === strip(b);
}

/** A copy that is its own layout (new id, revision 1). */
export function copyLayout(l: Layout, name: string, id: string, now: string): Layout {
  return { ...clone(l), id, name, base: l.base ?? l.id, rev: 1, updatedAt: now };
}

/** The widget placements of a page, as drawn: only the ones this version knows, hidden ones left out. */
export function drawn(l: Layout, page: string, catalog: Catalog = CATALOG): Placement[] {
  const specs = catalog.pages[page] ?? [];
  return (l.pages[page]?.widgets ?? []).filter((w) => !w.hidden && specs.some((s) => s.id === w.id));
}

/* ------------------------------------------------------------------ merging two windows' work */

const eqLayout = (a: Layout | undefined, b: Layout | undefined) => (a === undefined || b === undefined ? a === b : JSON.stringify(a) === JSON.stringify(b));

/**
 * Three-way merge of the layouts document: `base` is what this window last saw on the server, `local` what it has now and
 * `server` what the server holds. A layout changed on only one side takes that side. A layout changed on both sides keeps this
 * window's version and the other window's version is kept next to it as a copy, so nothing is lost without a word.
 */
export function mergeDocs(base: LayoutsDoc, local: LayoutsDoc, server: LayoutsDoc): { doc: LayoutsDoc; conflicts: string[] } {
  const by = (d: LayoutsDoc) => new Map(d.own.map((l) => [l.id, l]));
  const b = by(base);
  const l = by(local);
  const s = by(server);
  const ids = [...server.own.map((x) => x.id), ...local.own.map((x) => x.id).filter((id) => !s.has(id))];
  const own: Layout[] = [];
  const conflicts: string[] = [];
  const extra: Layout[] = [];
  for (const id of ids) {
    const bl = b.get(id);
    const ll = l.get(id);
    const sl = s.get(id);
    const localChanged = !eqLayout(bl, ll);
    const serverChanged = !eqLayout(bl, sl);
    let pick: Layout | undefined;
    if (!localChanged) pick = sl;
    else if (!serverChanged) pick = ll;
    else if (eqLayout(ll, sl)) pick = ll;
    else if (!ll) pick = sl; // deleted here, changed there: keep it
    else if (!sl) pick = ll; // deleted there, changed here: keep it
    else {
      pick = ll;
      conflicts.push(ll.name);
      extra.push({ ...clone(sl), id: newLayoutId(), name: `${sl.name} (other window)`, base: sl.base ?? sl.id });
    }
    if (pick) own.push(pick);
  }
  own.push(...extra);
  // a layout added on both sides under the same name: tell them apart
  const names: string[] = [];
  const fixed = own.map((x) => {
    const clash = names.some((n) => n.toLowerCase() === x.name.toLowerCase());
    const out = clash && !s.has(x.id) ? { ...x, name: uniqueName(x.name, names) } : x;
    names.push(out.name);
    return out;
  });
  const unreadable = [...(server.unreadable ?? [])];
  for (const u of local.unreadable ?? []) if (!unreadable.some((x) => JSON.stringify(x) === JSON.stringify(u))) unreadable.push(u);
  const doc: LayoutsDoc = { schema: Math.max(server.schema, local.schema, LAYOUT_SCHEMA), own: fixed, defaultId: local.defaultId !== base.defaultId ? local.defaultId : server.defaultId };
  if (unreadable.length) doc.unreadable = unreadable;
  return { doc, conflicts };
}
