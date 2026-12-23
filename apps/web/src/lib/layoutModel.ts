import { CATALOG, type Catalog, type WidgetSpec } from "./layoutCatalog";
import { wellFormed } from "./titleFit";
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
/** What the server stores at most (packages/ppos/domain/settings.py has the same numbers). */
export const MAX_OWN_LAYOUTS = 60;
export const MAX_LAYOUTS_BYTES = 600_000;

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
  /**
   * Which edits this version contains: per browser, the time of the last one made there (a time and not a count, so the same number
   * never comes up twice, also not after a restored backup). One version is newer than another when it contains everything the
   * other does; when neither does, they were changed at the same time and both are kept.
   */
  seen?: Record<string, number>;
  sidebar: { mode: SidebarMode; order: string[]; hidden: string[] };
  rightPanel: { mode: DockMode; widgets: { id: string; hidden: boolean }[]; collapsed: Record<string, boolean> };
  pages: Record<string, { widgets: Placement[] }>;
  week: WeekSizes;
  /** Fields of a newer version this one does not know: kept as they were. */
  extra?: Record<string, unknown>;
}

/** A layout the person deleted. Only an entry here means "deleted": a layout that is merely missing somewhere is put back. The entries (about 100 bytes each) are never removed: a device that was away for long would bring the layout back. */
export interface Deleted {
  id: string;
  rev: number;
  at: string;
  seen?: Record<string, number>;
}

/** How a layout is reached: its own shortcut and the page it opens. A field that is absent was never chosen. */
export interface LayoutQuick {
  /** "Alt+Shift+Digit4"; "" = removed. Absent: the default for its place in the list (lib/layoutKeys.ts). */
  key?: string;
  /** The page to open when this layout is chosen ("boards"); "" = stay where you are. */
  page?: string;
}

export interface LayoutsDoc {
  schema: number;
  own: Layout[];
  /** The workspace default: used on a device that has not chosen another. */
  defaultId: string;
  /** Entries that could not be read: written back untouched. */
  unreadable?: unknown[];
  deleted?: Deleted[];
  /** By layout id, the standard ones too. */
  quick?: Record<string, LayoutQuick>;
  /** Fields of a newer version this one does not know: written back untouched. */
  extra?: Record<string, unknown>;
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

/** JSON with sorted keys: equal for equal data, whatever order the fields were written in. */
export function stable(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, x[k]])) : x)) ?? "null";
}
export const same = (a: unknown, b: unknown): boolean => a === b || JSON.stringify(a) === JSON.stringify(b) || stable(a) === stable(b);

/** The fields of `o` that are not in `known`: a newer version's, kept when this one writes the object back. */
const others = (o: Record<string, unknown>, known: readonly string[]): Record<string, unknown> => Object.fromEntries(Object.entries(o).filter(([k]) => !known.includes(k)));

/** A name of at most 60 characters, never cut through the middle of an emoji. */
export const cleanName = (name: string): string => wellFormed(Array.from(name.trim()).slice(0, 60).join("")).trim();

export function newLayoutId(): string {
  const r = typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID().replace(/-/g, "") : Math.random().toString(36).slice(2) + Date.now().toString(36);
  return `u${r.slice(0, 10)}`;
}

/** A name with something behind it ("Desk (copy)"), at most 60 characters: the name gives way, not what is behind it. */
export const nameWith = (name: string, suffix: string): string => Array.from(cleanName(name)).slice(0, 60 - Array.from(suffix).length).join("").trim() + suffix;

/** "Name", "Name (2)", "Name (3)"... : the first one not taken. */
export function uniqueName(name: string, taken: readonly string[]): string {
  const base = cleanName(name) || "Layout";
  const used = new Set(taken.map((n) => n.toLowerCase()));
  if (!used.has(base.toLowerCase())) return base;
  const kind = /(?: \([^()]{1,20}\)){0,2}$/.exec(base)![0]; // "(copy)", "(before the restore)": stays readable in a long name
  const plain = base.slice(0, base.length - kind.length);
  for (let i = 2; i < 500; i++) {
    const c = nameWith(plain, `${kind} (${i})`);
    if (!used.has(c.toLowerCase())) return c;
  }
  return nameWith(base, ` ${Date.now()}`);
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
    ...others(o, ["laneRows", "dayWeights", "trayRem", "gridRem", "segmentsOff", "panelHidden"]),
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
    ...others(raw, ["id", "x", "y", "w", "h", "hidden", "fit"]),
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
  const known = new Set(["schema", "id", "name", "base", "rev", "updatedAt", "sidebar", "rightPanel", "pages", "week", "extra", "seen"]);
  const extra: Record<string, unknown> = isObj(raw.extra) ? { ...raw.extra } : {};
  for (const k of Object.keys(raw)) if (!known.has(k)) extra[k] = raw[k];
  const sb = isObj(raw.sidebar) ? raw.sidebar : {};
  const rp = isObj(raw.rightPanel) ? raw.rightPanel : {};
  const order = strings(sb.order);
  const hidden = strings(sb.hidden).filter((id) => !catalog.pinnedTabs.includes(id));
  // gadgets: stored order first (unknown kept), then the ones added since, hidden when they start off
  const stored: { id: string; hidden: boolean }[] = [];
  for (const g of Array.isArray(rp.widgets) ? rp.widgets : []) {
    if (isObj(g) && typeof g.id === "string" && g.id && !stored.some((s) => s.id === g.id)) stored.push({ ...others(g, ["id", "hidden"]), id: g.id, hidden: g.hidden === true });
  }
  for (const g of catalog.gadgets) if (!stored.some((s) => s.id === g.id)) stored.push({ id: g.id, hidden: g.off === true });
  const collapsed: Record<string, boolean> = {};
  if (isObj(rp.collapsed)) for (const [k, v] of Object.entries(rp.collapsed)) if (typeof v === "boolean" && k.length <= 40) collapsed[k] = v;
  const pages: Layout["pages"] = {};
  const rawPages = isObj(raw.pages) ? raw.pages : {};
  for (const key of new Set([...Object.keys(catalog.pages), ...Object.keys(rawPages)])) {
    const rawPage = rawPages[key];
    pages[key] = { ...(isObj(rawPage) ? others(rawPage, ["widgets"]) : {}), widgets: normalizeWidgets(isObj(rawPage) ? rawPage.widgets : [], catalog.pages[key] ?? []) };
  }
  const layout: Layout = {
    schema: typeof raw.schema === "number" && raw.schema >= 1 ? Math.floor(raw.schema) : LAYOUT_SCHEMA,
    id: raw.id,
    name: typeof raw.name === "string" && cleanName(raw.name) ? cleanName(raw.name) : "Layout",
    base: typeof raw.base === "string" ? raw.base : null,
    rev: int(raw.rev, 0, 1_000_000_000, 0),
    updatedAt: typeof raw.updatedAt === "string" ? raw.updatedAt.slice(0, 40) : "",
    sidebar: { ...others(sb, ["mode", "order", "hidden"]), mode: oneOf(sb.mode, SIDEBAR_MODES, "always"), order, hidden },
    rightPanel: { ...others(rp, ["mode", "widgets", "collapsed"]), mode: oneOf(rp.mode, DOCK_MODES, "shown"), widgets: stored, collapsed },
    pages,
    week: normalizeWeek(raw.week),
  };
  const seen = parseSeen(raw.seen);
  if (seen) layout.seen = seen;
  if (Object.keys(extra).length) layout.extra = extra;
  return upgradeLayout(layout);
}

function parseSeen(v: unknown): Record<string, number> | undefined {
  if (!isObj(v)) return undefined;
  const out = Object.entries(v).filter((e): e is [string, number] => typeof e[1] === "number" && Number.isFinite(e[1]) && e[1] > 0 && e[0].length <= 40);
  return out.length ? Object.fromEntries(out) : undefined;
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

const QUICK_FIELDS = ["key", "page"] as const;
const MAX_QUICK = 300;

function parseQuick(v: Record<string, unknown>): Record<string, LayoutQuick> | undefined {
  const out: [string, LayoutQuick][] = [];
  for (const [id, raw] of Object.entries(v).slice(0, MAX_QUICK)) {
    if (!isObj(raw) || !id || id.length > 64) continue;
    const q: Record<string, unknown> = others(raw, QUICK_FIELDS);
    for (const k of QUICK_FIELDS) if (typeof raw[k] === "string" && (raw[k] as string).length <= 40) q[k] = raw[k];
    out.push([id, q as LayoutQuick]);
  }
  return out.length ? Object.fromEntries(out) : undefined;
}

/**
 * Field by field: what was changed here wins, else what the server has. A field the server does not have (an older backup) is
 * not a removal: removing writes "".
 */
function mergeQuick(base: LayoutsDoc, local: LayoutsDoc, server: LayoutsDoc): Record<string, LayoutQuick> | undefined {
  const out: Record<string, LayoutQuick> = {};
  for (const id of new Set([...Object.keys(server.quick ?? {}), ...Object.keys(local.quick ?? {})])) {
    const b = base.quick?.[id];
    const l = local.quick?.[id];
    const s = server.quick?.[id];
    const q: LayoutQuick = { ...s };
    for (const k of QUICK_FIELDS) if (l?.[k] !== undefined && (s?.[k] === undefined || l[k] !== b?.[k])) q[k] = l[k];
    out[id] = q;
  }
  return Object.keys(out).length ? out : undefined;
}

export function parseLayoutsDoc(raw: unknown, catalog: Catalog = CATALOG): ParsedDoc {
  if (raw === undefined || raw === null || (isObj(raw) && Object.keys(raw).length === 0)) return { doc: EMPTY_DOC, problem: null };
  if (!isObj(raw) || !Array.isArray(raw.own ?? [])) return { doc: EMPTY_DOC, problem: "The layouts saved in your workspace could not be read. Nothing was changed or removed; what you change now is kept in this browser." };
  const own: Layout[] = [];
  const unreadable: unknown[] = [];
  // entries this version could not read are in `own` on the server and in `unreadable` in this browser's cache
  for (const r of [...((raw.own as unknown[] | undefined) ?? []), ...(Array.isArray(raw.unreadable) ? raw.unreadable : [])]) {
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
  const extra: Record<string, unknown> = { ...others(raw, ["schema", "own", "defaultId", "unreadable", "deleted", "quick", "extra"]), ...(isObj(raw.extra) ? raw.extra : {}) };
  // an older version of the app kept `quick` in this browser's cache as a field it did not know
  const quick = raw.quick ?? extra.quick;
  if (isObj(quick)) {
    delete extra.quick;
    const q = parseQuick(quick);
    if (q) doc.quick = q;
  } else if (quick !== undefined) extra.quick = quick;
  if (Array.isArray(raw.deleted)) {
    const deleted: Deleted[] = [];
    for (const d of raw.deleted as unknown[]) {
      if (!isObj(d) || typeof d.id !== "string" || !d.id || own.some((l) => l.id === d.id) || deleted.some((x) => x.id === d.id)) continue;
      const seen = parseSeen(d.seen);
      deleted.push({ ...others(d, ["id", "rev", "at", "seen"]), id: d.id, rev: int(d.rev, 0, 1_000_000_000, 0), at: typeof d.at === "string" ? d.at : "", ...(seen ? { seen } : {}) });
    }
    if (deleted.length) doc.deleted = deleted;
  } else if (raw.deleted !== undefined) extra.deleted = raw.deleted;
  if (Object.keys(extra).length) doc.extra = extra;
  return { doc, problem: null };
}

/**
 * The document as it is stored on the server. Fields and entries of a newer version go back where they were, and a layout that did
 * not change since `read` (what the server sent) is written back exactly as it came, so nothing this version cannot read is lost.
 */
export function wireDoc(doc: LayoutsDoc, read?: { raw: unknown; doc: LayoutsDoc }): Record<string, unknown> {
  const rawOwn = isObj(read?.raw) && Array.isArray(read.raw.own) ? (read.raw.own as unknown[]) : [];
  const own: unknown[] = doc.own.map((l) => {
    if (same(l, read?.doc.own.find((x) => x.id === l.id))) {
      const raw = rawOwn.find((r) => isObj(r) && r.id === l.id);
      if (raw) return raw;
    }
    const { extra, ...rest } = l;
    return { ...extra, ...rest };
  });
  return { ...doc.extra, schema: doc.schema, own: [...own, ...(doc.unreadable ?? [])], defaultId: doc.defaultId, ...(doc.deleted?.length ? { deleted: doc.deleted } : {}), ...(doc.quick ? { quick: doc.quick } : {}) };
}

/** Why this document is too big to be stored (null when it is not), in words for the person. */
export function limitProblem(doc: LayoutsDoc): string | null {
  const n = doc.own.length + (doc.unreadable?.length ?? 0);
  if (n > MAX_OWN_LAYOUTS + 1) return `You have ${n} layouts and at most ${MAX_OWN_LAYOUTS} can be kept in your workspace. Delete ${n - MAX_OWN_LAYOUTS} you no longer need.`;
  if (n > MAX_OWN_LAYOUTS) return `You have ${MAX_OWN_LAYOUTS} layouts, the most that can be kept. Delete one you no longer need, then try again.`;
  if (new TextEncoder().encode(JSON.stringify(wireDoc(doc))).length > MAX_LAYOUTS_BYTES) return "Your layouts take up all the space there is for them (600 KB). Delete one you no longer need, then try again.";
  return null;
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

type Version = Pick<Layout, "rev" | "seen">;
const joinSeen = (a: Version["seen"], b: Version["seen"]): Record<string, number> => {
  const out: Record<string, number> = { ...a };
  for (const [k, v] of Object.entries(b ?? {})) out[k] = Math.max(out[k] ?? 0, v);
  return out;
};
/** Does `a` contain every edit in `b`? Without a record of the edits, the higher number of saves decides. */
const contains = (a: Version, b: Version): boolean => (a.seen && b.seen ? Object.entries(b.seen).every(([k, v]) => (a.seen![k] ?? 0) >= v) : a.rev >= b.rev);
/** Does `a` contain every edit in `b`, and more? Never true for versions that do not say. */
export function newerThan(a: Version, b: Version): boolean {
  const as = a.seen ?? {};
  const bs = b.seen ?? {};
  return Object.entries(bs).every(([k, v]) => (as[k] ?? 0) >= v) && Object.entries(as).some(([k, v]) => v > (bs[k] ?? 0));
}
/** `next` as an edit made in this browser on top of `over` (the versions it replaces). */
export function edited<T extends Version>(next: T, browser: string, ...over: Version[]): T {
  const rev = Math.max(next.rev, ...over.map((v) => v.rev)) + 1;
  const seen = over.reduce((m, v) => joinSeen(m, v.seen), next.seen ?? {});
  return { ...next, rev, seen: { ...seen, [browser]: Math.max(Date.now(), (seen[browser] ?? 0) + 1) } };
}

const content = (l: Layout) => stable({ ...l, rev: 0, updatedAt: "", seen: undefined });

/** The same layout, ignoring bookkeeping (rev, time): is there anything to save? */
export function sameContent(a: Layout, b: Layout): boolean {
  return content(a) === content(b);
}

/** A copy that is its own layout (new id, revision 1). */
export function copyLayout(l: Layout, name: string, id: string, now: string): Layout {
  const { seen: _seen, ...rest } = clone(l);
  return { ...rest, id, name, base: l.base ?? l.id, rev: 1, updatedAt: now };
}

/** Lists that are really sets: what was added and removed counts, not the order. */
const SET_FIELDS = ["hidden", "segmentsOff"];

/**
 * Do to `target` what was done between `before` and `after`, and nothing else: a tab hidden in Balanced is hidden in
 * "Balanced (mine)", whose other differences stay.
 */
export function applyChange<T>(before: T, after: T, target: T, field = ""): T {
  if (same(before, after)) return target;
  if (isObj(before) && isObj(after) && isObj(target)) {
    const out: Record<string, unknown> = { ...target };
    for (const k of new Set([...Object.keys(before), ...Object.keys(after)])) {
      if (same(before[k], after[k])) continue;
      if (after[k] === undefined) delete out[k];
      else out[k] = applyChange(before[k], after[k], target[k], k);
    }
    return out as T;
  }
  if (Array.isArray(before) && Array.isArray(after) && Array.isArray(target)) {
    if (SET_FIELDS.includes(field)) return [...target.filter((x) => after.includes(x) || !before.includes(x)), ...after.filter((x) => !before.includes(x) && !target.includes(x))] as T;
    const withIds = (v: unknown[]): v is { id: string }[] => v.length > 0 && v.every((x) => isObj(x) && typeof x.id === "string");
    if (withIds(before) && withIds(after) && withIds(target)) {
      const was = new Map(before.map((x) => [x.id, x]));
      const have = new Map(target.map((x) => [x.id, x]));
      const next = new Map(after.map((x) => [x.id, have.has(x.id) && was.has(x.id) ? applyChange(was.get(x.id)!, x, have.get(x.id)!) : (have.get(x.id) ?? x)]));
      const moved = !same(before.map((x) => x.id), after.map((x) => x.id));
      const order = moved ? [...after.map((x) => x.id), ...target.map((x) => x.id).filter((id) => !next.has(id))] : target.map((x) => x.id);
      return order.map((id) => next.get(id) ?? have.get(id)!) as T;
    }
  }
  return after;
}

/** The widget placements of a page, as drawn: only the ones this version knows, hidden ones left out. */
export function drawn(l: Layout, page: string, catalog: Catalog = CATALOG): Placement[] {
  const specs = catalog.pages[page] ?? [];
  return (l.pages[page]?.widgets ?? []).filter((w) => !w.hidden && specs.some((s) => s.id === w.id));
}

/* ------------------------------------------------------------------ merging two windows' work */

/** A short id made from what a kept copy holds: two windows that keep the same version make the same copy, not two. */
function copyId(l: Layout): string {
  const text = content(l);
  let a = 0x811c9dc5;
  let b = 0x1b873593;
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    a = Math.imul(a ^ c, 0x01000193);
    b = Math.imul(b ^ c, 0x85ebca6b) ^ (b >>> 13);
  }
  return `u${(a >>> 0).toString(16).padStart(8, "0")}${(b >>> 0).toString(16).padStart(8, "0")}`;
}

type State = { layout: Layout; gone?: undefined } | { gone: Deleted; layout?: undefined } | undefined;
const statesOf = (d: LayoutsDoc): Map<string, State> => new Map<string, State>([...(d.deleted ?? []).map((g): [string, State] => [g.id, { gone: g }]), ...d.own.map((l): [string, State] => [l.id, { layout: l }])]);
export const stateIn = (d: LayoutsDoc, id: string): State => {
  const layout = d.own.find((l) => l.id === id);
  if (layout) return { layout };
  const gone = d.deleted?.find((g) => g.id === id);
  return gone && { gone };
};

export interface Merged {
  doc: LayoutsDoc;
  /** Names of layouts changed on both sides: this side's version stays, the other one is kept as a copy. */
  conflicts: string[];
  /** Names of layouts of which the server has an older version again (a restored backup): the newer one is kept as a copy. */
  restored: string[];
}

/**
 * Three-way merge of the layouts document: `base` is what this browser last saw on the server, `local` what it has now and
 * `server` what the server holds.
 *  - A layout changed on only one side takes that side; changed on both, the version that contains the other wins, and if neither
 *    does this browser's stays and the other is kept next to it as a copy.
 *  - A layout is only gone when someone deleted it (`deleted`). One that is just missing, for example because a backup from before it
 *    existed was restored, is kept and sent back.
 */
export function mergeDocs(base: LayoutsDoc, local: LayoutsDoc, server: LayoutsDoc): Merged {
  const b = statesOf(base);
  const l = statesOf(local);
  const s = statesOf(server);
  const own: Layout[] = [];
  const deleted: Deleted[] = [];
  const conflicts: string[] = [];
  const restored: string[] = [];
  const copies = new Map<string, Layout>();
  const keepCopy = (x: Layout, why: string) => {
    const { seen: _seen, ...rest } = clone(x);
    copies.set(copyId(x), { ...rest, id: copyId(x), name: nameWith(x.name, ` (${why})`), base: x.base ?? x.id });
  };
  // the server's order; one it does not have goes behind the one it follows here
  const order = server.own.map((x) => x.id);
  local.own.forEach((x, i) => {
    if (!order.includes(x.id)) order.splice(i === 0 ? 0 : order.indexOf(local.own[i - 1]!.id) + 1, 0, x.id);
  });
  for (const id of new Set([...order, ...s.keys(), ...l.keys()])) {
    const bs = b.get(id);
    const ls = l.get(id);
    const ss = s.get(id);
    let pick: State;
    if (!ss) pick = ls;
    else if (!ls || same(ls, ss)) pick = ss;
    else if (same(ls, bs)) {
      // nothing changed here since the server last had it
      pick = ss;
      if (ls.layout && ss.gone && !contains(ss.gone, ls.layout)) pick = ls; // brought back after that deletion: an old document
      else if (ls.layout && ss.layout && !contains(ss.layout, ls.layout) && !sameContent(ls.layout, ss.layout)) {
        restored.push(ls.layout.name);
        keepCopy(ls.layout, "before the restore");
      }
    } else if (same(ss, bs)) pick = ls;
    else if (ls.layout && ss.layout) {
      const mine = ls.layout;
      const theirs = ss.layout;
      // a version written by something that does not keep `seen` cannot be compared by it
      const known = !!theirs.seen && !same(theirs.seen, bs?.layout?.seen);
      if (sameContent(mine, theirs)) pick = known && newerThan(mine, theirs) ? ls : ss;
      else if (known && newerThan(theirs, mine)) pick = ss;
      else if (known && newerThan(mine, theirs)) pick = ls;
      else {
        pick = { layout: { ...mine, rev: Math.max(mine.rev, theirs.rev) + 1, seen: joinSeen(mine.seen, theirs.seen) } };
        conflicts.push(mine.name);
        keepCopy(theirs, "other window");
      }
    } else if (ls.layout && ss.gone && newerThan(ss.gone, ls.layout)) pick = ss; // deleted by someone who had seen this very version
    else if (ls.gone && ss.layout && newerThan(ls.gone, ss.layout) && !same(ss.layout.seen, bs?.layout?.seen)) pick = ls;
    else if (ls.layout) pick = { layout: { ...ls.layout, rev: Math.max(ls.layout.rev, ss.gone!.rev + 1), seen: joinSeen(ls.layout.seen, ss.gone!.seen) } }; // deleted there, changed here: keep it
    else pick = ss; // deleted here, changed there: keep it; deleted on both sides: the same
    if (pick?.layout) own.push(pick.layout);
    else if (pick?.gone) deleted.push(pick.gone);
  }
  // unless this very copy is there already; one that was deleted before is made anew
  for (const [id, copy] of copies) if (!own.some((x) => x.id === id)) own.push(deleted.some((d) => d.id === id) ? { ...copy, id: newLayoutId() } : copy);
  const place = (d: Deleted) => server.deleted?.findIndex((x) => x.id === d.id) ?? -1;
  deleted.sort((x, y) => (place(x) < 0 ? Infinity : place(x)) - (place(y) < 0 ? Infinity : place(y)) || 0);
  // a layout added on both sides under the same name: tell them apart (counts as an edit, so it is not taken for a second version)
  const names = own.filter((x) => s.has(x.id)).map((x) => x.name);
  const fixed = own.map((x) => {
    if (s.has(x.id)) return x;
    const clash = names.some((n) => n.toLowerCase() === x.name.toLowerCase());
    const out = clash ? edited({ ...x, name: uniqueName(x.name, names) }, "names") : x;
    names.push(out.name);
    return out;
  });
  // what neither can read: the server's, plus what it lost (never a second version of one it still has)
  const idOf = (u: unknown) => (isObj(u) && typeof u.id === "string" ? u.id : undefined);
  const unreadable = [...(server.unreadable ?? [])];
  for (const u of local.unreadable ?? []) {
    const id = idOf(u);
    if (id !== undefined && (s.has(id) || unreadable.some((x) => idOf(x) === id))) continue;
    if (!unreadable.some((x) => same(x, u))) unreadable.push(u);
  }
  const empty = server === EMPTY_DOC; // the server has no document at all
  const doc: LayoutsDoc = { schema: Math.max(server.schema, local.schema, LAYOUT_SCHEMA), own: fixed, defaultId: empty || local.defaultId !== base.defaultId ? local.defaultId : server.defaultId };
  if (unreadable.length) doc.unreadable = unreadable;
  if (deleted.length) doc.deleted = deleted;
  const quick = mergeQuick(base, local, server);
  if (quick) doc.quick = quick;
  const extra = empty ? local.extra : server.extra;
  if (extra) doc.extra = extra;
  return { doc, conflicts, restored };
}
