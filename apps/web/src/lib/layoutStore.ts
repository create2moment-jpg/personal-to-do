import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "./api";
import { CATALOG } from "./layoutCatalog";
import {
  clone,
  copyLayout,
  DOCK_MODES,
  EMPTY_DOC,
  isStandardId,
  type Layout,
  type LayoutsDoc,
  layoutFromLegacy,
  legacyIsCustomised,
  type LegacyPrefs,
  LAYOUT_SCHEMA,
  mergeDocs,
  newLayoutId,
  normalizeLayout,
  parseLayoutsDoc,
  SIDEBAR_MODES,
  sameContent,
  touch,
  uniqueName,
} from "./layoutModel";
import { BALANCED, standardLayout, STANDARD_LAYOUTS } from "./layoutStandard";
import { queryClient } from "./queries";

/**
 * Where layouts live. The list of own layouts is one document in the workspace settings on the server (so it is in backups and
 * in `ppos export`) and is cached in localStorage so the first paint already has the right layout. Which layout is active is a
 * per-device choice that falls back to the workspace default. Everything that used to be a separate per-device preference
 * (sidebar tabs, gadgets, panel mode, Week sizes) now reads and writes the active layout through here.
 */

const CACHE_KEY = "ppos.layouts.v1";
const ACTIVE_KEY = "ppos.layout.active.v1";
const SIZES_KEY = "ppos.layout.sizes.v1";
const DRAFT_KEY = "ppos.layout.draft.v1";
export const LAYOUT_KEYS = { cache: CACHE_KEY, active: ACTIVE_KEY, sizes: SIZES_KEY, draft: DRAFT_KEY } as const;

export type SizeClass = "small" | "medium" | "large";
export const SIZE_CLASSES: { id: SizeClass; label: string; hint: string }[] = [
  { id: "small", label: "Laptop or small window", hint: "under 1600 px wide" },
  { id: "medium", label: "Desktop", hint: "1600 to 2559 px wide" },
  { id: "large", label: "Large screen", hint: "2560 px wide and up" },
];
export const sizeClassOf = (width: number): SizeClass => (width >= 2560 ? "large" : width >= 1600 ? "medium" : "small");
export type SizeRules = Partial<Record<SizeClass, string>>;

export interface Draft {
  /** The layout as it was when editing began (what Reset and "unsaved changes" compare to). */
  original: Layout;
  layout: Layout;
  baseId: string;
  baseRev: number;
  /** Editing a standard layout: saving makes an own copy. */
  fromStandard: boolean;
  past: Layout[];
  future: Layout[];
}

export type SyncState = "idle" | "saving" | "offline";

interface Store {
  doc: LayoutsDoc;
  base: LayoutsDoc;
  problem: string | null;
  rawProblem: unknown;
  deviceActive: string | null;
  sizes: SizeRules;
  sizeClass: SizeClass;
  draft: Draft | null;
  sync: SyncState;
  /** The layout in force, without any draft. */
  active: Layout;
  /** What is drawn: the draft while editing, else the active layout. */
  effective: Layout;
  activeId: string;
  /** Why the active layout is not the plain device choice (a size rule), for the Settings card. */
  viaSize: boolean;
  version: number;
}

/* ------------------------------------------------------------------ storage helpers */

const lsGet = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const lsSet = (k: string, v: string | null) => {
  try {
    if (v === null) localStorage.removeItem(k);
    else localStorage.setItem(k, v);
  } catch {
    /* storage blocked: kept for this page only */
  }
};
const lsJson = (k: string): unknown => {
  try {
    const raw = lsGet(k);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
};
const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const now = () => new Date().toISOString();

/** What the old per-device preference keys say right now (they stay in place; nothing is deleted). */
export function readLegacy(): LegacyPrefs {
  const nav = lsJson("ppos.nav.v1");
  const gad = lsJson("ppos.gadgets.v1");
  const app = lsJson("ppos.appearance");
  const wk = lsJson("ppos.week.prefs.v1");
  const list = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const gadObj = isObj(gad) ? gad : {};
  const appObj = isObj(app) ? app : {};
  const collapsed: Record<string, boolean> = {};
  if (isObj(gadObj.collapsed)) for (const [k, v] of Object.entries(gadObj.collapsed)) if (typeof v === "boolean") collapsed[k] = v;
  const wkObj = isObj(wk) ? wk : {};
  return {
    nav: { order: isObj(nav) ? list(nav.order) : [], hidden: isObj(nav) ? list(nav.hidden) : [] },
    gadgets: { order: list(gadObj.order), hidden: isObj(gad) ? list(gadObj.hidden) : CATALOG.gadgets.filter((g) => g.off).map((g) => g.id), collapsed },
    sidebarMode: SIDEBAR_MODES.includes(appObj.sidebar as never) ? (appObj.sidebar as never) : "always",
    dockMode: DOCK_MODES.includes(appObj.dock as never) ? (appObj.dock as never) : "shown",
    week: { laneRows: wkObj.laneRows as never, dayWeights: wkObj.dayWeights as never, trayRem: wkObj.trayRem as never, gridRem: wkObj.gridRem as never, segmentsOff: wkObj.segmentsOff as never, panelHidden: wkObj.panelHidden as never },
  };
}

/* ------------------------------------------------------------------ the store */

const listeners = new Set<() => void>();
let locked = false; // the stored document could not be read: never write over it
let flushTimer: number | undefined;
let retry = 0;
let syncing: Promise<void> | null = null;

function allOwn(doc: LayoutsDoc): Layout[] {
  return doc.own;
}
const findIn = (doc: LayoutsDoc, id: string): Layout | undefined => allOwn(doc).find((l) => l.id === id) ?? standardLayout(id);
const exists = (doc: LayoutsDoc, id: string | null | undefined): id is string => !!id && !!findIn(doc, id);

function derive(s: Omit<Store, "active" | "effective" | "activeId" | "viaSize" | "version">, version: number): Store {
  const rule = s.sizes[s.sizeClass];
  const viaSize = exists(s.doc, rule);
  const activeId = viaSize ? rule! : exists(s.doc, s.deviceActive) ? s.deviceActive : exists(s.doc, s.doc.defaultId) ? s.doc.defaultId : "balanced";
  const active = findIn(s.doc, activeId) ?? BALANCED;
  return { ...s, active, effective: s.draft ? s.draft.layout : active, activeId, viaSize, version };
}

function loadDraft(): Draft | null {
  const raw = lsJson(DRAFT_KEY);
  if (!isObj(raw)) return null;
  const original = normalizeLayout(raw.original);
  const layout = normalizeLayout(raw.layout);
  if (!original || !layout || typeof raw.baseId !== "string") return null;
  return { original, layout, baseId: raw.baseId, baseRev: typeof raw.baseRev === "number" ? raw.baseRev : 0, fromStandard: raw.fromStandard === true, past: [], future: [] };
}

function init(): Store {
  const cache = lsJson(CACHE_KEY);
  let doc = EMPTY_DOC;
  let base = EMPTY_DOC;
  let problem: string | null = null;
  let deviceActive: string | null = lsGet(ACTIVE_KEY) || null;
  if (isObj(cache) && cache.doc) {
    const p = parseLayoutsDoc(cache.doc);
    doc = p.doc;
    base = parseLayoutsDoc(cache.base).doc;
    problem = typeof cache.problem === "string" ? cache.problem : null;
  } else {
    // first run after the update: what the old preferences said becomes "My layout", unless nothing was customised
    const legacy = readLegacy();
    if (legacyIsCustomised(legacy)) {
      const mine = layoutFromLegacy(legacy, BALANCED, "My layout", newLayoutId(), now());
      doc = { ...EMPTY_DOC, own: [mine] };
      deviceActive = mine.id;
      lsSet(ACTIVE_KEY, mine.id);
      lsSet(CACHE_KEY, JSON.stringify({ doc, base, problem: null }));
    }
  }
  const sizes = lsJson(SIZES_KEY);
  const sz: SizeRules = {};
  if (isObj(sizes)) for (const c of SIZE_CLASSES) if (typeof sizes[c.id] === "string") sz[c.id] = sizes[c.id] as string;
  locked = problem !== null;
  const draft = loadDraft();
  return derive({ doc, base, problem, rawProblem: undefined, deviceActive, sizes: sz, sizeClass: typeof window === "undefined" ? "medium" : sizeClassOf(window.innerWidth), draft, sync: "idle" }, 0);
}

let store: Store = init();

function emit(next: Omit<Store, "active" | "effective" | "activeId" | "viaSize" | "version">) {
  store = derive(next, store.version + 1);
  listeners.forEach((l) => l());
}

const dirty = () => JSON.stringify(store.doc) !== JSON.stringify(store.base);

function persistCache() {
  lsSet(CACHE_KEY, JSON.stringify({ doc: store.doc, base: store.base, problem: store.problem }));
}

function persistDraft() {
  const d = store.draft;
  lsSet(DRAFT_KEY, d ? JSON.stringify({ original: d.original, layout: d.layout, baseId: d.baseId, baseRev: d.baseRev, fromStandard: d.fromStandard }) : null);
}

export const subscribeLayout = (l: () => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
export const getLayoutStore = () => store;
export const getEffectiveLayout = (): Layout => store.effective;
/** The layout in force, ignoring any draft being edited. */
export const getActiveLayout = (): Layout => store.active;

export function useLayoutStore(): Store {
  return useSyncExternalStore(subscribeLayout, getLayoutStore, getLayoutStore);
}
export function useLayout(): Layout {
  return useSyncExternalStore(subscribeLayout, getEffectiveLayout, getEffectiveLayout);
}

/** Standard layouts first, then your own. */
export const allLayouts = (doc: LayoutsDoc = store.doc): Layout[] => [...STANDARD_LAYOUTS, ...doc.own];

/* ------------------------------------------------------------------ writing the document */

function setDoc(doc: LayoutsDoc, extra: Partial<Pick<Store, "deviceActive" | "sizes">> = {}) {
  const deviceActive = extra.deviceActive === undefined ? store.deviceActive : extra.deviceActive || null;
  if (extra.deviceActive !== undefined) lsSet(ACTIVE_KEY, deviceActive);
  if (extra.sizes) lsSet(SIZES_KEY, JSON.stringify(extra.sizes));
  emit({ ...store, doc, deviceActive, sizes: extra.sizes ?? store.sizes });
  persistCache();
  scheduleFlush();
}

function scheduleFlush(ms = 700) {
  if (locked || typeof window === "undefined") return;
  window.clearTimeout(flushTimer);
  flushTimer = window.setTimeout(() => void sync(), ms);
}

interface Snapshot {
  doc: LayoutsDoc;
  deviceActive: string | null;
  sizes: SizeRules;
}
const snapshot = (): Snapshot => ({ doc: store.doc, deviceActive: store.deviceActive, sizes: store.sizes });
function restoreSnapshot(s: Snapshot) {
  setDoc(s.doc, { deviceActive: s.deviceActive, sizes: s.sizes });
}

/** Make the layout in force this one (on this device; with a size rule for this screen, that rule is what changes). */
export function activate(id: string) {
  if (!exists(store.doc, id)) return;
  const rule = store.sizes[store.sizeClass];
  if (rule && exists(store.doc, rule)) setDoc(store.doc, { sizes: { ...store.sizes, [store.sizeClass]: id } });
  else setDoc(store.doc, { deviceActive: id });
}

/** Swap in a copy when the active layout is a standard one; otherwise change it in place. Returns the layout that now holds the change. */
function commitActive(next: Layout, quiet = false): void {
  const cur = store.active;
  if (sameContent(next, cur)) return;
  if (isStandardId(cur.id)) {
    const before = snapshot();
    const copy = copyLayout(next, uniqueName(`${cur.name} (mine)`, store.doc.own.map((l) => l.name)), newLayoutId(), now());
    const rule = store.sizes[store.sizeClass];
    const viaRule = rule === cur.id;
    setDoc({ ...store.doc, own: [...store.doc.own, copy] }, viaRule ? { sizes: { ...store.sizes, [store.sizeClass]: copy.id } } : { deviceActive: copy.id });
    if (!quiet) toast(`Saved as your own layout, “${copy.name}”`, { description: `${cur.name} stays as it was.`, action: { label: "Undo", onClick: () => restoreSnapshot(before) } });
    return;
  }
  const own = store.doc.own.map((l) => (l.id === cur.id ? touch(next, now()) : l));
  setDoc({ ...store.doc, own });
}

/** Change the active layout (the old settings controls and drag handles come through here). While editing, the change goes to the draft. */
export function updateActive(fn: (l: Layout) => Layout) {
  if (store.draft) return editDraft(fn);
  commitActive(fn(clone(store.active)));
}

/* ------------------------------------------------------------------ managing layouts */

export function duplicateLayout(id: string, name?: string): string | null {
  const src = findIn(store.doc, id);
  if (!src) return null;
  const copy = copyLayout(src, uniqueName(name ?? `${src.name} (copy)`, store.doc.own.map((l) => l.name).concat(STANDARD_LAYOUTS.map((l) => l.name))), newLayoutId(), now());
  setDoc({ ...store.doc, own: [...store.doc.own, copy] });
  return copy.id;
}

export function renameLayout(id: string, name: string) {
  const l = store.doc.own.find((x) => x.id === id);
  const clean = name.trim().slice(0, 60);
  if (!l || !clean || clean === l.name) return;
  const taken = store.doc.own.filter((x) => x.id !== id).map((x) => x.name).concat(STANDARD_LAYOUTS.map((x) => x.name));
  setDoc({ ...store.doc, own: store.doc.own.map((x) => (x.id === id ? touch({ ...x, name: uniqueName(clean, taken) }, now()) : x)) });
}

export function deleteLayout(id: string) {
  if (!store.doc.own.some((l) => l.id === id)) return;
  const before = snapshot();
  const doc: LayoutsDoc = { ...store.doc, own: store.doc.own.filter((l) => l.id !== id), defaultId: store.doc.defaultId === id ? "balanced" : store.doc.defaultId };
  const sizes: SizeRules = Object.fromEntries(Object.entries(store.sizes).filter(([, v]) => v !== id));
  const gone = store.doc.own.find((l) => l.id === id)!;
  setDoc(doc, { sizes, deviceActive: store.deviceActive === id ? null : store.deviceActive });
  toast(`Deleted “${gone.name}”`, { action: { label: "Undo", onClick: () => restoreSnapshot(before) } });
}

export function setWorkspaceDefault(id: string) {
  if (!exists(store.doc, id)) return;
  setDoc({ ...store.doc, defaultId: id });
}

export function setSizeRule(size: SizeClass, id: string | null) {
  const sizes = { ...store.sizes };
  if (id && exists(store.doc, id)) sizes[size] = id;
  else delete sizes[size];
  setDoc(store.doc, { sizes });
}

/** Follow the workspace default again on this device. */
export function useWorkspaceDefaultHere() {
  lsSet(ACTIVE_KEY, null);
  emit({ ...store, deviceActive: null });
}

export function createFrom(id: string, name: string): string | null {
  const src = findIn(store.doc, id);
  if (!src) return null;
  const copy = copyLayout(src, uniqueName(name, store.doc.own.map((l) => l.name).concat(STANDARD_LAYOUTS.map((l) => l.name))), newLayoutId(), now());
  setDoc({ ...store.doc, own: [...store.doc.own, copy] });
  activate(copy.id);
  return copy.id;
}

/* ---- export and import of one layout as a file ---- */

export const LAYOUT_FILE_FORMAT = "ppos-layout";

export function layoutFileText(id: string): string | null {
  const l = findIn(store.doc, id);
  return l ? JSON.stringify({ format: LAYOUT_FILE_FORMAT, version: 1, exportedAt: now(), layout: l }, null, 2) : null;
}

export function parseLayoutFile(text: string): { ok: true; layout: Layout } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "This is not a layout file (it is not valid JSON)." };
  }
  if (!isObj(data) || data.format !== LAYOUT_FILE_FORMAT) return { ok: false, error: "This is not a layout file from this app." };
  if (typeof data.version !== "number" || data.version > 1) return { ok: false, error: "This layout file comes from a newer version of the app." };
  const l = normalizeLayout(data.layout);
  if (!l) return { ok: false, error: "The layout in this file is incomplete." };
  return { ok: true, layout: l };
}

export function importLayout(l: Layout): string {
  const copy = copyLayout(l, uniqueName(l.name, store.doc.own.map((x) => x.name).concat(STANDARD_LAYOUTS.map((x) => x.name))), newLayoutId(), now());
  setDoc({ ...store.doc, own: [...store.doc.own, { ...copy, base: l.base }] });
  return copy.id;
}

/** The sidebar, gadget, panel and Week parts of the layout in force, in the shapes the old settings file used. */
export function loadLayoutViews() {
  const l = store.effective;
  const known = (id: string) => (CATALOG.gadgets as { id: string }[]).some((g) => g.id === id);
  return {
    nav: { order: l.sidebar.order, hidden: l.sidebar.hidden },
    gadgets: { order: l.rightPanel.widgets.filter((g) => known(g.id)).map((g) => g.id), hidden: l.rightPanel.widgets.filter((g) => g.hidden && known(g.id)).map((g) => g.id), collapsed: l.rightPanel.collapsed },
    sidebarMode: l.sidebar.mode,
    dockMode: l.rightPanel.mode,
    week: { ...l.week },
  };
}

/* ------------------------------------------------------------------ the server */

function emitSync(sync: SyncState) {
  if (store.sync !== sync) emit({ ...store, sync });
}

/** Reconcile this window's layouts with the server's: merge, adopt what others changed, push what we changed. */
export function sync(serverLayouts?: unknown): Promise<void> {
  if (syncing && serverLayouts === undefined) return syncing;
  const run = async () => {
    try {
      let raw = serverLayouts;
      if (raw === undefined) {
        emitSync(dirty() ? "saving" : store.sync);
        const s = await api.settings();
        queryClient.setQueryData(["settings"], s);
        raw = s.layouts;
      }
      const parsed = parseLayoutsDoc(raw);
      if (parsed.problem) {
        locked = true;
        emit({ ...store, problem: parsed.problem, rawProblem: raw, doc: EMPTY_DOC, base: EMPTY_DOC, sync: "idle" });
        persistCache();
        return;
      }
      if (locked && store.problem) return; // still the unreadable one: wait for an explicit "start fresh"
      const server = parsed.doc;
      const local = store.doc;
      const { doc: merged, conflicts } = mergeDocs(store.base, local, server);
      const needsPush = JSON.stringify(merged) !== JSON.stringify(server);
      let saved = server;
      if (needsPush) {
        const res = await api.updateSettings({ layouts: merged as unknown as Record<string, unknown> });
        queryClient.setQueryData(["settings"], res);
        saved = parseLayoutsDoc(res.layouts).doc;
      }
      // changes made while this was going on are applied on top of the merged result
      const during = store.doc;
      const after = during === local ? saved : mergeDocs(local, during, saved).doc;
      retry = 0;
      emit({ ...store, doc: after, base: saved, problem: null, sync: "idle" });
      persistCache();
      if (conflicts.length) toast(`${conflicts.join(", ")} was changed in two windows`, { description: "Both versions are kept: the other one is saved as a copy." });
      if (JSON.stringify(after) !== JSON.stringify(saved)) scheduleFlush(300);
    } catch {
      // offline or the server is busy: the work is in this browser; try again shortly
      emitSync("offline");
      retry = Math.min(retry + 1, 6);
      if (dirty()) scheduleFlush(2000 * 2 ** retry);
    }
  };
  const p = run().finally(() => {
    if (syncing === p) syncing = null;
  });
  syncing = p;
  return p;
}

/** The settings arrived (first load, or after a restore): reconcile. */
export function adoptServerLayouts(raw: unknown) {
  void sync(raw);
}

/** The stored document was unreadable and the person chose to start again with an empty list. */
export async function startFresh(): Promise<void> {
  try {
    const res = await api.updateSettings({ layouts: {} });
    queryClient.setQueryData(["settings"], res);
    locked = false;
    emit({ ...store, problem: null, rawProblem: undefined, doc: EMPTY_DOC, base: EMPTY_DOC });
    persistCache();
  } catch {
    toast.error("Could not reach the server, so nothing was changed.");
  }
}

/** The text of the document that could not be read, so it can be saved before starting fresh. */
export const unreadableText = (): string => JSON.stringify(store.rawProblem ?? null, null, 2);

if (typeof window !== "undefined") {
  window.addEventListener("resize", () => {
    const c = sizeClassOf(window.innerWidth);
    if (c !== store.sizeClass) emit({ ...store, sizeClass: c });
  });
  // another window of this browser changed the cache: take it unless we have changes of our own waiting
  window.addEventListener("storage", (e) => {
    if (e.key === CACHE_KEY && !dirty()) {
      const cache = lsJson(CACHE_KEY);
      if (isObj(cache) && cache.doc) {
        const p = parseLayoutsDoc(cache.doc);
        emit({ ...store, doc: p.doc, base: parseLayoutsDoc(cache.base).doc });
      }
    } else if (e.key === ACTIVE_KEY) emit({ ...store, deviceActive: lsGet(ACTIVE_KEY) || null });
    else if (e.key === SIZES_KEY) {
      const sizes = lsJson(SIZES_KEY);
      const sz: SizeRules = {};
      if (isObj(sizes)) for (const c of SIZE_CLASSES) if (typeof sizes[c.id] === "string") sz[c.id] = sizes[c.id] as string;
      emit({ ...store, sizes: sz });
    }
  });
  const wake = () => {
    if (document.visibilityState === "visible" && !store.draft) void sync();
  };
  document.addEventListener("visibilitychange", wake);
  window.addEventListener("online", () => void sync());
}

/* ------------------------------------------------------------------ edit mode (a draft) */

const HISTORY = 100;

export const isEditing = (): boolean => store.draft !== null;
export const useEditing = (): boolean => useSyncExternalStore(subscribeLayout, isEditing, isEditing);
export const useDraft = (): Draft | null => useSyncExternalStore(subscribeLayout, () => store.draft, () => store.draft);

export function startEdit() {
  if (store.draft) return;
  const a = store.active;
  const draft: Draft = { original: clone(a), layout: clone(a), baseId: a.id, baseRev: a.rev, fromStandard: isStandardId(a.id), past: [], future: [] };
  emit({ ...store, draft });
  persistDraft();
}

export function editDraft(fn: (l: Layout) => Layout) {
  const d = store.draft;
  if (!d) return;
  const next = fn(clone(d.layout));
  if (JSON.stringify(next) === JSON.stringify(d.layout)) return;
  emit({ ...store, draft: { ...d, layout: next, past: [...d.past, d.layout].slice(-HISTORY), future: [] } });
  persistDraft();
}

export function undoDraft() {
  const d = store.draft;
  if (!d || !d.past.length) return;
  emit({ ...store, draft: { ...d, layout: d.past[d.past.length - 1]!, past: d.past.slice(0, -1), future: [d.layout, ...d.future] } });
  persistDraft();
}

export function redoDraft() {
  const d = store.draft;
  if (!d || !d.future.length) return;
  emit({ ...store, draft: { ...d, layout: d.future[0]!, past: [...d.past, d.layout], future: d.future.slice(1) } });
  persistDraft();
}

/** Back to how the layout was when editing began (one step, so Undo brings the edits back). */
export function resetDraft() {
  const d = store.draft;
  if (!d) return;
  editDraft(() => clone(d.original));
}

export function cancelEdit() {
  if (!store.draft) return;
  emit({ ...store, draft: null });
  persistDraft();
}

export const draftChanged = (d: Draft | null): boolean => !!d && !sameContent(d.layout, d.original);

export type SaveResult = { ok: true; id: string } | { ok: false; conflict: true };

/** Keep the edits. `asNew` saves them as a new layout (and makes it the active one); a standard layout always does. */
export async function saveDraft(opts: { asNew?: string; force?: boolean } = {}): Promise<SaveResult> {
  const d = store.draft;
  if (!d) return { ok: false, conflict: true };
  const taken = store.doc.own.map((l) => l.name).concat(STANDARD_LAYOUTS.map((l) => l.name));
  if (opts.asNew !== undefined || d.fromStandard) {
    const name = opts.asNew !== undefined ? opts.asNew : `${d.original.name} (mine)`;
    const copy = copyLayout(d.layout, uniqueName(name, taken), newLayoutId(), now());
    const rule = store.sizes[store.sizeClass];
    const viaRule = !!rule && exists(store.doc, rule);
    emit({ ...store, draft: null });
    persistDraft();
    setDoc({ ...store.doc, own: [...store.doc.own, copy] }, viaRule ? { sizes: { ...store.sizes, [store.sizeClass]: copy.id } } : { deviceActive: copy.id });
    return { ok: true, id: copy.id };
  }
  // an own layout: has another window saved it since editing began?
  if (!opts.force) {
    try {
      await sync();
    } catch {
      /* offline: save here, the merge happens later */
    }
    const live = store.doc.own.find((l) => l.id === d.baseId);
    if (live && live.rev !== d.baseRev) return { ok: false, conflict: true };
  }
  const saved = touch({ ...d.layout, id: d.baseId }, now());
  const own = store.doc.own.some((l) => l.id === d.baseId) ? store.doc.own.map((l) => (l.id === d.baseId ? saved : l)) : [...store.doc.own, saved];
  emit({ ...store, draft: null });
  persistDraft();
  setDoc({ ...store.doc, own });
  return { ok: true, id: saved.id };
}

/* ------------------------------------------------------------------ tests */

/** Test helper: start over with the given storage (the module reads it once). */
export function __resetLayoutStore() {
  window.clearTimeout(flushTimer);
  syncing = null;
  retry = 0;
  store = init();
  listeners.forEach((l) => l());
}

export { LAYOUT_SCHEMA };
