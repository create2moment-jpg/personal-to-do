import { useSyncExternalStore } from "react";
import { toast } from "sonner";
import { api } from "./api";
import { CATALOG } from "./layoutCatalog";
import {
  applyChange,
  cleanName,
  clone,
  copyLayout,
  type Deleted,
  DOCK_MODES,
  edited,
  EMPTY_DOC,
  isStandardId,
  type Layout,
  type LayoutQuick,
  type LayoutsDoc,
  layoutFromLegacy,
  legacyIsCustomised,
  type LegacyPrefs,
  LAYOUT_SCHEMA,
  limitProblem,
  mergeDocs,
  nameWith,
  newerThan,
  newLayoutId,
  normalizeLayout,
  parseLayoutsDoc,
  same,
  SIDEBAR_MODES,
  sameContent,
  stateIn,
  uniqueName,
  wireDoc,
} from "./layoutModel";
import { BALANCED, standardLayout, STANDARD_LAYOUTS } from "./layoutStandard";
import { loadPanelCollapsed } from "./panelState";
import { queryClient } from "./queries";
import { inShareView } from "./shareView";

/**
 * Where layouts live. The list of own layouts is one document in the workspace settings on the server (so it is in backups and
 * in `ppos export`) and is cached in localStorage so the first paint already has the right layout. Which layout is active is a
 * per-device choice that falls back to the workspace default. Everything that used to be a separate per-device preference
 * (sidebar tabs, gadgets, panel mode, Week sizes) now reads and writes the active layout through here.
 *
 * How nothing gets lost:
 *  - All windows of one browser share the cache (`doc`, and `base`: what the server last had). A window takes in what the cache
 *    holds before every change of its own, so windows follow each other and never work from an old copy.
 *  - Syncs run one after another: read the server, merge, write with the revision that was read. If someone else saved in between
 *    the server refuses (409) and it starts over.
 *  - A layout only disappears because of an entry in `deleted`, never because it is missing somewhere.
 */

const CACHE_KEY = "ppos.layouts.v1";
const ACTIVE_KEY = "ppos.layout.active.v1";
const SIZES_KEY = "ppos.layout.sizes.v1";
const DRAFT_KEY = "ppos.layout.draft.v1"; // plus "." and the id of the tab that is editing
const BROWSER_KEY = "ppos.layout.browser.v1";
const TAB_KEY = "ppos.layout.tab.v1"; // sessionStorage
const LEFT_KEY = "ppos.layout.left.v1"; // sessionStorage: this tab's page was closed or reloaded properly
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

/** An edit that was not finished: its tab was closed or crashed. */
export interface LeftoverDraft {
  key: string;
  name: string;
  /** When it was last worked on (ISO), or "" when not known. */
  at: string;
}

/** `refused`: the server answers but does not take the layouts (too many, too large, not signed in); `syncMessage` says why. */
export type SyncState = "idle" | "saving" | "offline" | "refused";

export interface LayoutStore {
  doc: LayoutsDoc;
  base: LayoutsDoc;
  problem: string | null;
  rawProblem: unknown;
  deviceActive: string | null;
  sizes: SizeRules;
  sizeClass: SizeClass;
  draft: Draft | null;
  sync: SyncState;
  /** What is wrong, for `refused`. */
  syncMessage: string | null;
  /** The layout in force, without any draft. */
  active: Layout;
  /** What is drawn: the draft while editing, else the active layout. */
  effective: Layout;
  activeId: string;
  /** Why the active layout is not the plain device choice (a size rule), for the Settings card. */
  viaSize: boolean;
  version: number;
}
type Derived = "active" | "effective" | "activeId" | "viaSize" | "version";

/* ------------------------------------------------------------------ the world outside (replaced in tests) */

interface Box {
  get(k: string): string | null;
  /** False when nothing could be stored. */
  set(k: string, v: string | null): boolean;
  keys(): string[];
}
type SettingsAnswer = { layouts?: unknown; layouts_rev?: string };
type ToastOptions = { description?: string; action?: { label: string; onClick: () => void }; cancel?: { label: string; onClick: () => void }; duration?: number; id?: string };
export interface LayoutEnv {
  local: Box;
  session: Box;
  load(): Promise<SettingsAnswer>;
  save(changes: { layouts: Record<string, unknown>; expected_layouts_rev?: string }): Promise<SettingsAnswer>;
  /** The settings as the server just sent them. */
  onSettings(s: SettingsAnswer): void;
  lastSettings(): SettingsAnswer | undefined;
  toast(message: string, options?: ToastOptions): void;
  error(message: string, options?: ToastOptions): void;
  width(): number;
}

function box(storage: () => Storage): Box {
  return {
    get(k) {
      try {
        return storage().getItem(k);
      } catch {
        return null;
      }
    },
    set(k, v) {
      try {
        if (v === null) storage().removeItem(k);
        else storage().setItem(k, v);
        return true;
      } catch {
        return false; // storage blocked or full: kept for this page only
      }
    },
    keys() {
      try {
        const s = storage();
        return Array.from({ length: s.length }, (_, i) => s.key(i)).filter((k): k is string => k !== null);
      } catch {
        return [];
      }
    },
  };
}

const browserEnv: LayoutEnv = {
  local: box(() => localStorage),
  session: box(() => sessionStorage),
  load: () => api.settings(),
  save: (c) => api.updateSettings(c),
  onSettings: (s) => void queryClient.setQueryData<SettingsAnswer>(["settings"], s),
  lastSettings: () => queryClient.getQueryData(["settings"]),
  toast: (m, o) => void toast(m, o),
  error: (m, o) => void toast.error(m, o),
  width: () => (typeof window === "undefined" ? 1920 : window.innerWidth),
};

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);
const parse = (raw: string | null): unknown => {
  try {
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
};
const lsJson = (k: string): unknown => parse(browserEnv.local.get(k));
const now = () => new Date().toISOString();
const randomId = (n: number) => newLayoutId().slice(1, n + 1);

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

const FLUSH_MS = 700;
const ANSWER_MS = 20_000; // longer without an answer counts as offline
const SAVE_WAIT_MS = 4_000; // how long Save waits to hear about other windows before it saves here
const HISTORY = 100;
const BEAT_MS = 30_000;
const DEAD_MS = 180_000; // a tab that has not been heard of for this long is not editing any more

export type SaveResult =
  | { ok: true; id: string }
  /** The layout was saved by another window meanwhile: ask what to do. */
  | { ok: false; conflict: true }
  /** Nothing was saved: Cancel came first, or there is no room (already said in a message). */
  | { ok: false; conflict: false; reason: "cancelled" | "limit"; message: string };

const statusOf = (e: unknown): number | undefined => (isObj(e) || e instanceof Error ? (e as { status?: unknown }).status : undefined) as number | undefined;
const textOf = (e: unknown) => (e instanceof Error ? e.message : String(e));
const findIn = (doc: LayoutsDoc, id: string): Layout | undefined => doc.own.find((l) => l.id === id) ?? standardLayout(id);
const exists = (doc: LayoutsDoc, id: string | null | undefined): id is string => !!id && !!findIn(doc, id);
const namesIn = (doc: LayoutsDoc, but?: string) => [...doc.own.filter((l) => l.id !== but), ...STANDARD_LAYOUTS].map((l) => l.name);

export function createLayoutStore(env: LayoutEnv) {
  const { local, session } = env;
  const listeners = new Set<() => void>();
  let store!: LayoutStore;
  let life = 0; // counts resets: what an earlier life still waits for is ignored
  let flushTimer: ReturnType<typeof setTimeout> | undefined;
  let beatTimer: ReturnType<typeof setInterval> | undefined;
  let retry = 0;
  let clashes = 0; // rounds in a row in which every save was refused because the server had another version
  let said: string | null = null; // the last refusal shown, so it is said once
  let tail: Promise<void> = Promise.resolve(); // the last sync asked for; the next one starts when it is done
  let queued: Promise<void> | null = null; // asked for, not started yet
  let cacheRaw: string | null = null; // the shared cache as this window last saw it
  let baseMoves = 0; // how often another window moved `base`
  let known: string | undefined; // the layouts the server last sent to this window
  let mine = new Set<string>(); // layouts changed by this window that the server has not confirmed
  let browser = "";
  let tab = "";
  let editing = 0; // counts edit sessions, so a Save that waits notices a Cancel

  /* ---------------- reading and writing this browser's copy */

  function derive(s: Omit<LayoutStore, Derived>, version: number): LayoutStore {
    const rule = s.sizes[s.sizeClass];
    const viaSize = exists(s.doc, rule);
    const activeId = viaSize ? rule! : exists(s.doc, s.deviceActive) ? s.deviceActive : exists(s.doc, s.doc.defaultId) ? s.doc.defaultId : "balanced";
    const active = findIn(s.doc, activeId) ?? BALANCED;
    return { ...s, active, effective: s.draft ? s.draft.layout : active, activeId, viaSize, version };
  }

  function emit(change: Partial<Omit<LayoutStore, Derived>>) {
    store = derive({ ...store, ...change }, store.version + 1);
    listeners.forEach((l) => l());
  }

  const readSizes = (): SizeRules => {
    const sizes = parse(local.get(SIZES_KEY));
    const out: SizeRules = {};
    if (isObj(sizes)) for (const c of SIZE_CLASSES) if (typeof sizes[c.id] === "string") out[c.id] = sizes[c.id] as string;
    return out;
  };

  function init(): LayoutStore {
    const raw = local.get(CACHE_KEY);
    const cache = parse(raw);
    let doc = EMPTY_DOC;
    let base = EMPTY_DOC;
    let deviceActive: string | null = local.get(ACTIVE_KEY) || null;
    cacheRaw = raw;
    if (isObj(cache) && cache.doc) {
      const p = parseLayoutsDoc(cache.doc);
      doc = p.doc;
      base = parseLayoutsDoc(cache.base).doc;
      if (p.problem) local.set(`${CACHE_KEY}.unreadable`, raw); // the cache itself is broken: set aside, not written over
    } else if (raw !== null) local.set(`${CACHE_KEY}.unreadable`, raw);
    else {
      // first run after the update: what the old preferences said becomes "My layout", unless nothing was customised
      const legacy = readLegacy();
      if (legacyIsCustomised(legacy)) {
        const l = edited({ ...layoutFromLegacy(legacy, BALANCED, "My layout", newLayoutId(), now()), rev: 0 }, browser);
        doc = { ...EMPTY_DOC, own: [l] };
        deviceActive = l.id;
        mine.add(l.id);
        local.set(ACTIVE_KEY, l.id);
        cacheRaw = JSON.stringify({ doc, base });
        local.set(CACHE_KEY, cacheRaw);
      }
    }
    return derive({ doc, base, problem: null, rawProblem: undefined, deviceActive, sizes: readSizes(), sizeClass: sizeClassOf(env.width()), draft: loadOwnDraft(), sync: "idle", syncMessage: null }, 0);
  }

  const dirty = () => !same(store.doc, store.base);

  function persist() {
    const raw = JSON.stringify({ doc: store.doc, base: store.base });
    if (local.set(CACHE_KEY, raw)) cacheRaw = raw;
  }

  /** Keep the objects that did not change, so what is drawn from them is not drawn again. */
  function reuse(next: LayoutsDoc): LayoutsDoc {
    return { ...next, own: next.own.map((l) => { const was = store.doc.own.find((o) => o.id === l.id); return was && same(was, l) ? was : l; }) };
  }

  /** This window's unconfirmed changes that are (now) in what the server or another window has are not its own any more. */
  function settleMine(doc: LayoutsDoc) {
    for (const id of mine) {
      const have = stateIn(store.doc, id);
      const there = stateIn(doc, id);
      if (!have || same(have, there)) mine.delete(id);
    }
  }

  /** Take in what another window of this browser wrote to the shared cache since this one last looked. */
  function pull() {
    const raw = local.get(CACHE_KEY);
    if (raw === null || raw === cacheRaw) return;
    cacheRaw = raw;
    const cache = parse(raw);
    if (!isObj(cache) || !cache.doc) return;
    const p = parseLayoutsDoc(cache.doc);
    if (p.problem) return;
    let doc = p.doc;
    const base = parseLayoutsDoc(cache.base).doc;
    // normally their copy already has this window's changes in it; if the two wrote at the very same moment it does not
    for (const id of mine) {
      const have = stateIn(store.doc, id);
      const there = stateIn(doc, id);
      if (!have || same(have, there)) continue;
      const hv = (have.layout ?? have.gone)!;
      const tv = there && (there.layout ?? there.gone)!;
      if (tv && newerThan(tv, hv)) mine.delete(id);
      else if (!tv || newerThan(hv, tv) || (have.layout && !tv)) doc = withState(doc, id, have);
      else doc = mergeDocs({ ...EMPTY_DOC }, { ...doc, own: have.layout ? [have.layout] : [], deleted: have.gone ? [have.gone] : undefined }, doc).doc;
    }
    if (!same(base, store.base)) baseMoves++;
    settleMine(base);
    const patched = doc !== p.doc;
    emit({ doc: reuse(doc), base });
    if (patched) persist();
    if (dirty()) scheduleFlush(patched ? FLUSH_MS : 3000); // the window that made the change may be gone by then
  }

  const withState = (doc: LayoutsDoc, id: string, s: { layout?: Layout; gone?: Deleted }): LayoutsDoc => {
    const own = s.layout ? (doc.own.some((l) => l.id === id) ? doc.own.map((l) => (l.id === id ? s.layout! : l)) : [...doc.own, s.layout]) : doc.own.filter((l) => l.id !== id);
    const deleted = [...(doc.deleted ?? []).filter((d) => d.id !== id), ...(s.gone ? [s.gone] : [])];
    const { deleted: _d, ...rest } = doc;
    return { ...rest, own, ...(deleted.length ? { deleted } : {}) };
  };
  const without = (doc: LayoutsDoc, l: Layout): LayoutsDoc => {
    const { rev, seen } = edited(l, browser);
    return withState(doc, l.id, { gone: { id: l.id, rev, at: now(), seen } });
  };
  const put = (doc: LayoutsDoc, l: Layout): LayoutsDoc => withState(doc, l.id, { layout: l });
  /** `next` as a change made here to `was` (the version it replaces; a deletion counts). */
  const touched = (next: Layout, ...was: { rev: number; seen?: Record<string, number> }[]): Layout => ({ ...edited(next, browser, ...was), updatedAt: now() });
  const fresh = (l: Layout, name: string): Layout => touched({ ...copyLayout(l, name, newLayoutId(), now()), rev: 0 });

  /** Which layout this device uses (with a size rule for this screen, that rule is what changes). */
  function setDevice(change: { deviceActive?: string | null; sizes?: SizeRules }) {
    if (change.deviceActive !== undefined) local.set(ACTIVE_KEY, change.deviceActive);
    if (change.sizes) local.set(SIZES_KEY, JSON.stringify(change.sizes));
    emit(change);
  }
  const deviceFor = (doc: LayoutsDoc, id: string) => (exists(doc, store.sizes[store.sizeClass]) ? { sizes: { ...store.sizes, [store.sizeClass]: id } } : { deviceActive: id });

  /** A change made in this window. */
  function commit(doc: LayoutsDoc, device: { deviceActive?: string | null; sizes?: SizeRules } = {}) {
    for (const l of doc.own) if (!same(stateIn(store.doc, l.id), { layout: l })) mine.add(l.id);
    for (const d of doc.deleted ?? []) if (!same(stateIn(store.doc, d.id), { gone: d })) mine.add(d.id);
    if (device.deviceActive !== undefined) local.set(ACTIVE_KEY, device.deviceActive);
    if (device.sizes) local.set(SIZES_KEY, JSON.stringify(device.sizes));
    emit({ doc, ...device });
    persist();
    scheduleFlush();
  }

  /** Is there room for this document, which has a layout more than before? Says so when there is not. */
  function roomFor(doc: LayoutsDoc): boolean {
    const full = limitProblem(doc);
    if (full) env.error(full, { id: "layouts-full" });
    return !full;
  }

  /* ---------------- changing the active layout */

  function activate(id: string) {
    pull();
    if (exists(store.doc, id)) setDevice(deviceFor(store.doc, id));
  }

  /** Put the device back to `before` unless something else was chosen since. */
  function deviceBack(from: string, before: { deviceActive: string | null; sizes: SizeRules }): { deviceActive?: string | null; sizes?: SizeRules } {
    const sizes = { ...store.sizes };
    let moved = false;
    for (const c of SIZE_CLASSES) {
      if (sizes[c.id] !== from || before.sizes[c.id] === from) continue;
      moved = true;
      if (before.sizes[c.id]) sizes[c.id] = before.sizes[c.id];
      else delete sizes[c.id];
    }
    return { ...(moved ? { sizes } : {}), ...(store.deviceActive === from && before.deviceActive !== from ? { deviceActive: before.deviceActive } : {}) };
  }

  /** Change the layout in force. A standard one is never changed: the change goes to your own copy of it, made if there is none. */
  function commitActive(fn: (l: Layout) => Layout): void {
    const cur = store.active;
    const next = fn(clone(cur));
    if (sameContent(next, cur)) return;
    if (!isStandardId(cur.id)) return commit(put(store.doc, touched(next, cur)));
    const before = { deviceActive: store.deviceActive, sizes: store.sizes };
    const name = `${cur.name} (mine)`;
    const have = store.doc.own.find((l) => l.base === cur.id && l.name === name);
    if (have) {
      // your copy has changes of its own: do to it what was just done, and nothing else
      const after = normalizeLayout(applyChange(cur, next, have)) ?? have;
      const changed = sameContent(after, have) ? have : touched(after, have);
      commit(changed === have ? store.doc : put(store.doc, changed), deviceFor(store.doc, have.id));
      env.toast(`Switched to your own layout, “${name}”`, {
        description: `The change was made there. ${cur.name} stays as it was.`,
        action: {
          label: "Undo",
          onClick: () => {
            pull();
            const at = store.doc.own.find((l) => l.id === have.id);
            const doc = at && changed !== have && same(at, changed) ? put(store.doc, touched({ ...have }, at)) : store.doc;
            commit(doc, deviceBack(have.id, before));
          },
        },
      });
      return;
    }
    const copy = fresh(next, uniqueName(name, store.doc.own.map((l) => l.name)));
    const doc = put(store.doc, copy);
    if (!roomFor(doc)) return;
    commit(doc, deviceFor(store.doc, copy.id));
    env.toast(`Saved as your own layout, “${copy.name}”`, {
      description: `${cur.name} stays as it was.`,
      action: {
        label: "Undo",
        onClick: () => {
          pull();
          const at = store.doc.own.find((l) => l.id === copy.id);
          // changed again since: that work is kept, only this device goes back
          commit(at && same(at, copy) ? without(store.doc, at) : store.doc, deviceBack(copy.id, before));
        },
      },
    });
  }

  function updateActive(fn: (l: Layout) => Layout) {
    if (store.draft) return editDraft(fn);
    pull();
    commitActive(fn);
  }

  /* ---------------- managing layouts */

  function duplicateLayout(id: string, name?: string): string | null {
    pull();
    const src = findIn(store.doc, id);
    if (!src) return null;
    const copy = fresh(src, uniqueName(name ?? nameWith(src.name, " (copy)"), namesIn(store.doc)));
    const doc = put(store.doc, copy);
    if (!roomFor(doc)) return null;
    const page = store.doc.quick?.[id]?.page;
    commit(page ? { ...doc, quick: { ...doc.quick, [copy.id]: { page } } } : doc);
    return copy.id;
  }

  function renameLayout(id: string, name: string) {
    pull();
    const l = store.doc.own.find((x) => x.id === id);
    const clean = cleanName(name);
    if (!l || !clean || clean === l.name) return;
    commit(put(store.doc, touched({ ...l, name: uniqueName(clean, namesIn(store.doc, id)) }, l)));
  }

  function deleteLayout(id: string) {
    pull();
    const gone = store.doc.own.find((l) => l.id === id);
    if (!gone) return;
    const at = store.doc.own.indexOf(gone);
    const wasDefault = store.doc.defaultId === id;
    const before = { deviceActive: store.deviceActive, sizes: store.sizes };
    const doc = { ...without(store.doc, gone), defaultId: wasDefault ? "balanced" : store.doc.defaultId };
    const sizes: SizeRules = Object.fromEntries(Object.entries(store.sizes).filter(([, v]) => v !== id));
    commit(doc, { sizes, ...(store.deviceActive === id ? { deviceActive: null } : {}) });
    env.toast(`Deleted “${gone.name}”`, {
      action: {
        label: "Undo",
        onClick: () => {
          pull();
          if (store.doc.own.some((l) => l.id === id)) return; // it is back already
          const mark = store.doc.deleted?.find((d) => d.id === id);
          const back = touched(gone, ...(mark ? [mark] : []));
          const next = put(store.doc, back);
          next.own = next.own.filter((l) => l.id !== id);
          next.own.splice(at, 0, back);
          // whatever else was chosen in the meantime stays
          const s = { ...store.sizes };
          for (const c of SIZE_CLASSES) if (before.sizes[c.id] === id && !s[c.id]) s[c.id] = id;
          commit({ ...next, defaultId: wasDefault && next.defaultId === "balanced" ? id : next.defaultId }, { sizes: s, ...(before.deviceActive === id && store.deviceActive === null ? { deviceActive: id } : {}) });
        },
      },
    });
  }

  function setWorkspaceDefault(id: string) {
    pull();
    if (exists(store.doc, id)) commit({ ...store.doc, defaultId: id });
  }

  /** A layout's shortcut ("" removes it) or the page it opens ("" = none). Works for standard layouts too. */
  function setQuick(id: string, change: LayoutQuick) {
    pull();
    if (!exists(store.doc, id)) return;
    commit({ ...store.doc, quick: { ...store.doc.quick, [id]: { ...store.doc.quick?.[id], ...change } } });
  }

  function setSizeRule(size: SizeClass, id: string | null) {
    pull();
    const sizes = { ...store.sizes };
    if (id && exists(store.doc, id)) sizes[size] = id;
    else delete sizes[size];
    setDevice({ sizes });
  }

  function createFrom(id: string, name: string): string | null {
    const made = duplicateLayout(id, name);
    if (made) activate(made);
    return made;
  }

  function layoutFileText(id: string): string | null {
    const l = findIn(store.doc, id);
    return l ? JSON.stringify({ format: LAYOUT_FILE_FORMAT, version: 1, exportedAt: now(), layout: l }, null, 2) : null;
  }

  function parseLayoutFile(text: string): { ok: true; layout: Layout } | { ok: false; error: string } {
    const data = parse(text);
    if (data === undefined) return { ok: false, error: "This is not a layout file (it is not valid JSON)." };
    if (!isObj(data) || data.format !== LAYOUT_FILE_FORMAT) return { ok: false, error: "This is not a layout file from this app." };
    if (typeof data.version !== "number" || data.version > 1) return { ok: false, error: "This layout file comes from a newer version of the app." };
    const l = normalizeLayout(data.layout);
    if (!l) return { ok: false, error: "The layout in this file is incomplete." };
    const full = limitProblem(put(store.doc, { ...l, id: newLayoutId() }));
    if (full) return { ok: false, error: full };
    return { ok: true, layout: l };
  }

  function importLayout(l: Layout): string {
    pull();
    const copy = { ...fresh(l, uniqueName(l.name, namesIn(store.doc))), base: l.base };
    const doc = put(store.doc, copy);
    const full = limitProblem(doc);
    if (full) throw new Error(full); // parseLayoutFile already said so
    commit(doc);
    return copy.id;
  }

  /* ---------------- the server */

  function scheduleFlush(ms = FLUSH_MS) {
    clearTimeout(flushTimer);
    flushTimer = setTimeout(() => void sync(), ms);
  }

  const answer = <T,>(p: Promise<T>): Promise<T> =>
    new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error("no answer")), ANSWER_MS);
      p.then(resolve, reject).finally(() => clearTimeout(t));
    });

  function refuse(message: string) {
    emit({ sync: "refused", syncMessage: message });
    if (said !== message) env.error(message, { id: "layouts-full", description: "Your changes are kept in this browser until then." });
    said = message;
  }

  /** One round: read the server, merge, write. Runs only from the queue. */
  async function round(): Promise<void> {
    const my = life;
    try {
      let refused = 0;
      for (let i = 0; i < 6 && refused < 3; i++) {
        pull();
        let moves = baseMoves;
        if (dirty() && store.sync !== "refused") emit({ sync: "saving" });
        const got = await answer(env.load());
        if (my !== life) return;
        known = JSON.stringify(got.layouts ?? {});
        env.onSettings(got);
        pull();
        if (moves !== baseMoves) continue; // another window heard from the server meanwhile: this answer may be the older one
        const read = parseLayoutsDoc(got.layouts);
        if (read.problem) {
          // never write over what cannot be read; what this browser has stays
          retry = 0;
          emit({ problem: read.problem, rawProblem: got.layouts, sync: "idle", syncMessage: null });
          return;
        }
        const { doc: merged, conflicts, restored } = mergeDocs(store.base, store.doc, read.doc);
        settle(read.doc, merged);
        if (conflicts.length) env.toast(`${conflicts.join(", ")} was changed in two windows`, { description: "Both versions are kept: the other one is saved as a copy." });
        if (restored.length) env.toast(`${restored.join(", ")} is back to the version in the backup`, { description: "The newer version is kept as a copy, “(before the restore)”." });
        if (same(merged, read.doc)) return done();
        const full = limitProblem(merged);
        if (full) return refuse(full);
        moves = baseMoves;
        let saved: SettingsAnswer;
        try {
          saved = await answer(env.save({ layouts: wireDoc(merged, { raw: got.layouts, doc: read.doc }), expected_layouts_rev: got.layouts_rev }));
        } catch (e) {
          if (my === life && statusOf(e) === 409) {
            refused++; // someone saved in between: read and merge again
            continue;
          }
          throw e;
        }
        if (my !== life) return;
        known = JSON.stringify(saved.layouts ?? {});
        env.onSettings(saved);
        pull();
        if (moves !== baseMoves) continue; // which of the two is newer is not known: ask
        const now_ = parseLayoutsDoc(saved.layouts).doc;
        settle(now_, mergeDocs(merged, store.doc, now_).doc); // with what was changed while this was going on
        return done();
      }
      if (refused < 3) return scheduleFlush(1000); // the other windows are busy: let them finish
      clashes++;
      if (clashes > 1) refuse("Your layouts cannot be saved because they keep changing on the server. Is the app running twice on the same data folder?");
      scheduleFlush(1000 * 2 ** Math.min(clashes, 6));
    } catch (e) {
      if (my !== life) return;
      const status = statusOf(e);
      if (status !== undefined && status >= 400 && status < 500 && status !== 408 && status !== 423 && status !== 429) {
        retry = 0;
        refuse(status === 401 || status === 403 ? textOf(e) : `Your layouts could not be saved to the workspace: ${textOf(e)}`);
        return; // the same answer would come again: the next change, or coming back to this window, tries again
      }
      // offline or the server is busy: the work is in this browser; try again shortly
      emit({ sync: dirty() ? "offline" : "idle", syncMessage: null });
      retry = Math.min(retry + 1, 6);
      if (dirty()) scheduleFlush(1000 * 2 ** retry);
    }
  }

  function settle(base: LayoutsDoc, doc: LayoutsDoc) {
    emit({ base, doc: reuse(doc), problem: null, rawProblem: undefined });
    persist();
    settleMine(base);
  }

  function done() {
    retry = 0;
    clashes = 0;
    said = null;
    emit({ sync: "idle", syncMessage: null });
    if (dirty()) scheduleFlush(300);
  }

  /** Reconcile with the server: adopt what others changed, push what was changed here. One at a time; the promise is done when a round that began after this call is. */
  function sync(): Promise<void> {
    if (queued) return queued;
    const p: Promise<void> = tail.then(() => {
      if (queued === p) queued = null;
      return round();
    });
    queued = p;
    tail = p.catch(() => undefined);
    return p;
  }

  /** The settings arrived or changed. What came along may already be old (answers overtake each other), so it is only a reason to look. */
  function adoptServerLayouts(raw: unknown) {
    if (JSON.stringify(raw ?? {}) !== known) void sync();
  }

  /** The stored document was unreadable and the person chose to start again with an empty list. Never replaces one that can be read. */
  async function startFresh(): Promise<void> {
    try {
      const got = await answer(env.load());
      env.onSettings(got);
      if (parseLayoutsDoc(got.layouts).problem) {
        const res = await answer(env.save({ layouts: {}, expected_layouts_rev: got.layouts_rev }));
        env.onSettings(res);
      } else env.toast("Your saved layouts can be read again", { description: "Nothing was replaced." });
    } catch (e) {
      env.error(statusOf(e) === 409 ? "The saved layouts just changed, so nothing was replaced. Look again." : "Could not reach the server, so nothing was changed.");
    }
    await sync();
  }

  /** The text of the document that could not be read, so it can be saved before starting fresh. */
  function unreadableText(): string {
    const raw = store.rawProblem ?? env.lastSettings()?.layouts;
    return JSON.stringify(raw ?? store.doc, null, 2);
  }

  /* ---------------- edit mode (a draft, which belongs to one tab) */

  const ownDraftKey = () => `${DRAFT_KEY}.${tab}`;

  function parseDraft(v: unknown): Draft | null {
    if (!isObj(v)) return null;
    const original = normalizeLayout(v.original);
    const layout = normalizeLayout(v.layout);
    if (!original || !layout || typeof v.baseId !== "string") return null;
    return { original, layout, baseId: v.baseId, baseRev: typeof v.baseRev === "number" ? v.baseRev : 0, fromStandard: v.fromStandard === true, past: [], future: [] };
  }

  /** Is this the page this tab showed before (a reload, going back), or a new one? A duplicated tab starts with a copy of this tab's sessionStorage, but only a page that was left has said so. */
  function enterTab() {
    const was = session.get(TAB_KEY);
    tab = was && session.get(LEFT_KEY) ? was : randomId(8);
    session.set(LEFT_KEY, null);
    session.set(TAB_KEY, tab);
  }

  function loadOwnDraft(): Draft | null {
    const d = parseDraft(parse(local.get(ownDraftKey())));
    if (d) beat();
    return d;
  }

  function persistDraft(open = true) {
    const d = store.draft;
    local.set(ownDraftKey(), d ? JSON.stringify({ original: d.original, layout: d.layout, baseId: d.baseId, baseRev: d.baseRev, fromStandard: d.fromStandard, at: now(), open }) : null);
  }

  function beat() {
    clearInterval(beatTimer);
    beatTimer = setInterval(() => (store.draft ? persistDraft() : clearInterval(beatTimer)), BEAT_MS);
  }

  function openDraft(draft: Draft) {
    editing++;
    emit({ draft });
    persistDraft();
    beat();
  }
  function closeDraft() {
    editing++;
    clearInterval(beatTimer);
    emit({ draft: null });
    persistDraft();
  }

  /** Begin editing a layout (the one in force when none is named). It is not made the active one until it is saved, so Cancel leaves everything as it was. */
  function startEdit(id?: string) {
    if (store.draft) return;
    pull();
    const a = (id !== undefined && findIn(store.doc, id)) || store.active;
    openDraft({ original: clone(a), layout: clone(a), baseId: a.id, baseRev: a.rev, fromStandard: isStandardId(a.id), past: [], future: [] });
  }

  function setDraft(d: Draft) {
    emit({ draft: d });
    persistDraft();
  }

  function editDraft(fn: (l: Layout) => Layout) {
    const d = store.draft;
    if (!d) return;
    const next = fn(clone(d.layout));
    if (!same(next, d.layout)) setDraft({ ...d, layout: next, past: [...d.past, d.layout].slice(-HISTORY), future: [] });
  }

  function undoDraft() {
    const d = store.draft;
    if (d?.past.length) setDraft({ ...d, layout: d.past[d.past.length - 1]!, past: d.past.slice(0, -1), future: [d.layout, ...d.future] });
  }

  function redoDraft() {
    const d = store.draft;
    if (d?.future.length) setDraft({ ...d, layout: d.future[0]!, past: [...d.past, d.layout], future: d.future.slice(1) });
  }

  /** Back to how the layout was when editing began (one step, so Undo brings the edits back). */
  function resetDraft() {
    const d = store.draft;
    if (d) editDraft(() => clone(d.original));
  }

  function cancelEdit() {
    if (store.draft) closeDraft();
  }

  /** Keep the edits. `asNew` saves them as a new layout (and makes it the active one); a standard layout always does. */
  async function saveDraft(opts: { asNew?: string; force?: boolean } = {}): Promise<SaveResult> {
    const cancelled: SaveResult = { ok: false, conflict: false, reason: "cancelled", message: "Nothing was saved." };
    const first = store.draft;
    if (!first) return cancelled;
    pull();
    if (opts.asNew !== undefined || first.fromStandard) {
      const copy = fresh(first.layout, uniqueName(opts.asNew ?? `${first.original.name} (mine)`, namesIn(store.doc)));
      const doc = put(store.doc, copy);
      const full = limitProblem(doc);
      if (full) {
        env.error(full, { id: "layouts-full", description: "You are still editing: nothing was lost." });
        return { ok: false, conflict: false, reason: "limit", message: full };
      }
      closeDraft();
      commit(doc, deviceFor(store.doc, copy.id));
      return { ok: true, id: copy.id };
    }
    if (!opts.force) {
      // has another window or device saved it since editing began? A slow or absent server is not waited for: the merge keeps both then
      const session_ = editing;
      let t: ReturnType<typeof setTimeout> | undefined;
      await Promise.race([sync(), new Promise<void>((r) => (t = setTimeout(r, SAVE_WAIT_MS)))]);
      clearTimeout(t);
      if (session_ !== editing) return cancelled; // Cancel was pressed while this waited
    }
    const d = store.draft!; // with what was changed while waiting
    const live = store.doc.own.find((l) => l.id === d.baseId);
    if (!opts.force && live && live.rev !== d.baseRev && !sameContent(live, d.original)) return { ok: false, conflict: true };
    const mark = store.doc.deleted?.find((x) => x.id === d.baseId);
    const name = cleanName(d.layout.name) || d.original.name;
    const saved = touched({ ...d.layout, id: d.baseId, name: name === live?.name ? name : uniqueName(name, namesIn(store.doc, d.baseId)) }, ...(live ? [live] : []), ...(mark ? [mark] : []));
    const doc = put(store.doc, saved);
    closeDraft();
    commit(doc, store.activeId === saved.id ? {} : deviceFor(store.doc, saved.id));
    return { ok: true, id: saved.id };
  }

  /* ---- an edit whose tab is gone ---- */

  function leftoverDraft(): LeftoverDraft | null {
    let best: LeftoverDraft | null = null;
    for (const key of local.keys()) {
      if (key !== DRAFT_KEY && !key.startsWith(`${DRAFT_KEY}.`)) continue;
      if (key === ownDraftKey()) continue;
      const v = parse(local.get(key));
      const d = parseDraft(v);
      if (!d || !isObj(v)) continue;
      const at = typeof v.at === "string" ? v.at : "";
      const age = at ? Date.now() - Date.parse(at) : Infinity;
      if (v.open === true && age < DEAD_MS) continue; // its tab is still editing
      if (sameContent(d.layout, d.original)) {
        if (age > 86_400_000) local.set(key, null); // edit mode was opened and nothing was changed: there is nothing in it
        continue;
      }
      if (!best || at > best.at) best = { key, name: d.layout.name, at };
    }
    return best;
  }

  /** Go on with an unfinished edit in this tab. False when there is none (any more). */
  function resumeLeftoverDraft(): boolean {
    const l = leftoverDraft();
    const d = l && parseDraft(parse(local.get(l.key)));
    if (!l || !d || store.draft) return false;
    openDraft(d);
    local.set(l.key, null);
    return true;
  }

  function discardLeftoverDraft() {
    const l = leftoverDraft();
    if (l) local.set(l.key, null);
  }

  /** At start-up: an edit was left unfinished. Ask; never start by itself. Not answering keeps it for next time. */
  function offerLeftoverDraft(open: () => void) {
    if (store.draft) return;
    const l = leftoverDraft();
    if (!l) return;
    env.toast(`Resume editing “${l.name}”?`, {
      id: "layout-leftover",
      description: "You have layout changes that were not saved.",
      duration: 20_000,
      action: { label: "Resume", onClick: () => { if (resumeLeftoverDraft()) open(); } },
      cancel: { label: "Discard", onClick: discardLeftoverDraft },
    });
  }

  /* ---------------- events of the page */

  function onStorage(key: string | null) {
    if (key === CACHE_KEY) pull();
    else if (key === ACTIVE_KEY) emit({ deviceActive: local.get(ACTIVE_KEY) || null });
    else if (key === SIZES_KEY) emit({ sizes: readSizes() });
  }
  function onResize() {
    const c = sizeClassOf(env.width());
    if (c !== store.sizeClass) emit({ sizeClass: c });
  }
  /** The page goes away (closed, reloaded, or kept for the Back button). */
  function onLeave() {
    session.set(LEFT_KEY, "1");
    if (store.draft) persistDraft(false);
  }
  /** Back from the Back button's memory. */
  function onReturn() {
    session.set(LEFT_KEY, null);
    if (store.draft) persistDraft();
  }

  function start() {
    life++;
    clearTimeout(flushTimer);
    clearInterval(beatTimer);
    tail = Promise.resolve();
    queued = null;
    retry = 0;
    clashes = 0;
    said = null;
    known = undefined;
    mine = new Set();
    browser = local.get(BROWSER_KEY) || randomId(6);
    local.set(BROWSER_KEY, browser);
    enterTab();
    store = init();
    listeners.forEach((l) => l());
  }
  /** Stop for good (tests: the window was closed). */
  function stop() {
    life++;
    clearTimeout(flushTimer);
    clearInterval(beatTimer);
  }
  start();

  return {
    get: () => store,
    subscribe: (l: () => void) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    useWorkspaceDefaultHere: () => setDevice({ deviceActive: null }),
    activate, updateActive, duplicateLayout, renameLayout, deleteLayout, setWorkspaceDefault, setSizeRule, setQuick, createFrom, layoutFileText, parseLayoutFile, importLayout,
    sync, adoptServerLayouts, startFresh, unreadableText,
    startEdit, editDraft, undoDraft, redoDraft, resetDraft, cancelEdit, saveDraft, leftoverDraft, resumeLeftoverDraft, discardLeftoverDraft, offerLeftoverDraft,
    onStorage, onResize, onLeave, onReturn, start, stop,
  };
}

export const LAYOUT_FILE_FORMAT = "ppos-layout";

/* ------------------------------------------------------------------ this window's store */

const main = createLayoutStore(browserEnv);

export const {
  /** Make the layout in force this one (on this device; with a size rule for this screen, that rule is what changes). */
  activate,
  /** Change the active layout (the old settings controls and drag handles come through here). While editing, the change goes to the draft. */
  updateActive,
  duplicateLayout,
  renameLayout,
  deleteLayout,
  setWorkspaceDefault,
  setSizeRule,
  /** A layout's shortcut or the page it opens. */
  setQuick,
  createFrom,
  layoutFileText,
  parseLayoutFile,
  importLayout,
  /** Follow the workspace default again on this device. */
  useWorkspaceDefaultHere,
  sync,
  adoptServerLayouts,
  startFresh,
  unreadableText,
  startEdit,
  editDraft,
  undoDraft,
  redoDraft,
  resetDraft,
  cancelEdit,
  saveDraft,
  leftoverDraft,
  resumeLeftoverDraft,
  discardLeftoverDraft,
  offerLeftoverDraft,
} = main;

export const subscribeLayout = main.subscribe;
export const getLayoutStore = main.get;
export const getEffectiveLayout = (): Layout => main.get().effective;
/** The layout in force, ignoring any draft being edited. */
export const getActiveLayout = (): Layout => main.get().active;

export function useLayoutStore(): LayoutStore {
  return useSyncExternalStore(subscribeLayout, getLayoutStore, getLayoutStore);
}
export function useLayout(): Layout {
  return useSyncExternalStore(subscribeLayout, getEffectiveLayout, getEffectiveLayout);
}

/** Standard layouts first, then your own. */
export const allLayouts = (doc: LayoutsDoc = main.get().doc): Layout[] => [...STANDARD_LAYOUTS, ...doc.own];

/** Where the layouts are saved right now, in words. */
export const syncText = (s: Pick<LayoutStore, "sync" | "syncMessage"> = main.get()): string =>
  s.sync === "saving" ? "Saving…" : s.sync === "offline" ? "Saved in this browser, will sync when the server is back" : s.sync === "refused" ? `Kept in this browser only. ${s.syncMessage ?? ""}`.trim() : "Saved";

/** The sidebar, gadget, panel and Week parts of the layout in force, in the shapes the old settings file used. */
export function loadLayoutViews() {
  const l = main.get().effective;
  const known = (id: string) => (CATALOG.gadgets as { id: string }[]).some((g) => g.id === id);
  return {
    nav: { order: l.sidebar.order, hidden: l.sidebar.hidden },
    gadgets: { order: l.rightPanel.widgets.filter((g) => known(g.id)).map((g) => g.id), hidden: l.rightPanel.widgets.filter((g) => g.hidden && known(g.id)).map((g) => g.id), collapsed: { ...l.rightPanel.collapsed, ...loadPanelCollapsed() } },
    sidebarMode: l.sidebar.mode,
    dockMode: l.rightPanel.mode,
    week: { ...l.week },
  };
}

export const isEditing = (): boolean => main.get().draft !== null;
export const useEditing = (): boolean => useSyncExternalStore(subscribeLayout, isEditing, isEditing);
const getDraft = () => main.get().draft;
export const useDraft = (): Draft | null => useSyncExternalStore(subscribeLayout, getDraft, getDraft);
export const draftChanged = (d: Draft | null): boolean => !!d && !sameContent(d.layout, d.original);

// (a share view follows no layouts: a word about them would name them)
if (typeof window !== "undefined" && !inShareView) {
  window.addEventListener("resize", main.onResize);
  window.addEventListener("storage", (e) => main.onStorage(e.key));
  window.addEventListener("pagehide", main.onLeave);
  window.addEventListener("pageshow", (e) => e.persisted && main.onReturn());
  document.addEventListener("visibilitychange", () => {
    if (document.visibilityState === "visible" && !isEditing()) void sync();
  });
  window.addEventListener("online", () => void sync());
}

/** Test helper: the page is reloaded (the module reads the storage again, as the same tab). */
export function __resetLayoutStore() {
  main.stop();
  main.onLeave();
  main.start();
}

export { LAYOUT_SCHEMA };
