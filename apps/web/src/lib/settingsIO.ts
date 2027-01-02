import { clampZoom } from "./zoom";
import { sanitizeAppearance } from "./theme";
import { sanitizeNavPrefs } from "./navPrefs";
import { parsePrefs } from "./weekPrefs";
import { BALANCED } from "./layoutStandard";
import { copyLayout, isStandardId, layoutFromLegacy, newLayoutId, normalizeLayout, uniqueName, type Layout } from "./layoutModel";
import { getLayoutStore, LAYOUT_KEYS, loadLayoutViews } from "./layoutStore";
import { PANEL_KEY } from "./panelState";
import { loadMisc, MISC_KEYS, type MiscPrefs, serializeMisc } from "./miscPrefs";

/** Export / import of this device's preferences (never any data). The file is checked field by field on the way in. */
export const SETTINGS_FORMAT = "ppos-settings";

const KEYS = {
  appearance: "ppos.appearance",
  zoom: "ppos.zoom",
  nav: "ppos.nav.v1",
  week: "ppos.week.prefs.v1",
  focus: "ppos.week.focus.v1",
  gadgets: "ppos.gadgets.v1",
  reminders: "ppos.reminders.v1",
  pinned: "ppos.sidebar.pinned",
} as const;

export interface SettingsFile {
  format: typeof SETTINGS_FORMAT;
  version: 1;
  exportedAt: string;
  prefs: {
    appearance?: unknown;
    zoom?: number;
    nav?: unknown;
    week?: unknown;
    focus?: boolean;
    gadgets?: unknown;
    reminders?: unknown;
    pinned?: boolean;
    /** The own layouts (the ones that came with the app are in the code), which is active on this device, and the screen-size choices. */
    layouts?: { own?: unknown[]; defaultId?: string; active?: string | null; sizes?: Record<string, string> };
    /** Today's Getting started card, the board minimap, the Notes second pane, the Prompt Book spread. */
    misc?: Partial<MiscPrefs>;
  };
}

const get = (k: string): string | null => {
  try {
    return localStorage.getItem(k);
  } catch {
    return null;
  }
};
const json = (k: string): unknown => {
  try {
    const raw = get(k);
    return raw ? JSON.parse(raw) : undefined;
  } catch {
    return undefined;
  }
};

export function buildSettingsFile(now = new Date()): SettingsFile {
  const zoom = get(KEYS.zoom);
  const views = loadLayoutViews();
  const store = getLayoutStore();
  return {
    format: SETTINGS_FORMAT,
    version: 1,
    exportedAt: now.toISOString(),
    prefs: {
      appearance: { ...(json(KEYS.appearance) as object | undefined), sidebar: views.sidebarMode, dock: views.dockMode },
      zoom: zoom === null ? undefined : clampZoom(zoom),
      // the sidebar, gadgets, panel and Week sizes are read from the layout in force (the old keys no longer change)
      nav: views.nav,
      week: { ...(json(KEYS.week) as object | undefined), ...views.week },
      focus: get(KEYS.focus) === "1",
      gadgets: views.gadgets,
      layouts: { own: store.doc.own, defaultId: store.doc.defaultId, active: store.deviceActive, sizes: store.sizes },
      reminders: json(KEYS.reminders),
      pinned: get(KEYS.pinned) === "1",
      misc: loadMisc(),
    },
  };
}

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === "object" && !Array.isArray(v);

function sanitizeReminders(v: unknown): Record<string, unknown> | undefined {
  if (!isObj(v)) return undefined;
  const lead = [1, 2, 5, 10, 15].includes(v.meetingLead as number) ? (v.meetingLead as number) : 5;
  return { enabled: v.enabled === true, meetings: v.meetings !== false, meetingLead: lead, timeboxes: v.timeboxes !== false, dueToday: v.dueToday !== false, renewals: v.renewals !== false, desktop: v.desktop !== false };
}

/** Parses and validates a settings file. Returns what to write per storage key, or an error message. Nothing is written here. */
export function parseSettingsFile(text: string): { ok: true; writes: Record<string, string | null>; sections: string[] } | { ok: false; error: string } {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return { ok: false, error: "This is not a settings file (it is not valid JSON)." };
  }
  if (!isObj(data) || data.format !== SETTINGS_FORMAT) return { ok: false, error: "This is not a settings file from this app." };
  if (data.version !== 1) return { ok: false, error: "This settings file comes from a newer version of the app." };
  const prefs = data.prefs;
  if (!isObj(prefs)) return { ok: false, error: "The settings file is empty." };
  const writes: Record<string, string | null> = {};
  const sections: string[] = [];
  if (isObj(prefs.appearance)) {
    writes[KEYS.appearance] = JSON.stringify(sanitizeAppearance(prefs.appearance));
    sections.push("appearance");
  }
  if (typeof prefs.zoom === "number") {
    writes[KEYS.zoom] = String(clampZoom(prefs.zoom));
    sections.push("zoom");
  }
  if (isObj(prefs.nav)) {
    writes[KEYS.nav] = JSON.stringify(sanitizeNavPrefs(prefs.nav));
    sections.push("sidebar items");
  }
  if (isObj(prefs.week)) {
    writes[KEYS.week] = JSON.stringify(parsePrefs(JSON.stringify(prefs.week)));
    sections.push("week view");
  }
  if (typeof prefs.focus === "boolean") writes[KEYS.focus] = prefs.focus ? "1" : "0";
  if (isObj(prefs.gadgets) && Array.isArray(prefs.gadgets.order) && Array.isArray(prefs.gadgets.hidden)) {
    // the dock reads these defensively (unknown gadgets are dropped); keep only well-formed fields
    const collapsed = isObj(prefs.gadgets.collapsed) ? Object.fromEntries(Object.entries(prefs.gadgets.collapsed).filter(([, v]) => typeof v === "boolean")) : {};
    writes[KEYS.gadgets] = JSON.stringify({ order: prefs.gadgets.order.filter((x) => typeof x === "string"), hidden: prefs.gadgets.hidden.filter((x) => typeof x === "string"), collapsed });
    writes[PANEL_KEY] = JSON.stringify(collapsed); // where the panel is folded is a choice of the device, not part of a layout
    sections.push("gadgets");
  }
  const rem = sanitizeReminders(prefs.reminders);
  if (rem) {
    writes[KEYS.reminders] = JSON.stringify(rem);
    sections.push("reminders");
  }
  if (isObj(prefs.misc)) {
    // a value that is not a boolean (or a plain id for the Notes pane) is the default; an absent key is removed so the default shows
    const m = prefs.misc;
    const raw = serializeMisc({
      gettingStarted: m.gettingStarted !== false,
      minimap: m.minimap !== false,
      smart: m.smart === true,
      spread: m.spread !== false,
      beside: typeof m.beside === "string" ? m.beside : null,
      voiceShowFirst: m.voiceShowFirst === true,
      voiceButton: m.voiceButton !== false,
    });
    for (const k of Object.keys(MISC_KEYS) as (keyof typeof MISC_KEYS)[]) writes[MISC_KEYS[k]] = raw[k];
    sections.push("view options");
  }
  const lay = layoutWrites(prefs, sections);
  if (lay) {
    Object.assign(writes, lay.writes);
    sections.push(lay.label);
  }
  if (typeof prefs.pinned === "boolean") writes[KEYS.pinned] = prefs.pinned ? "1" : "0";
  if (!sections.length && !Object.keys(writes).length) return { ok: false, error: "The settings file has nothing this app can use." };
  return { ok: true, writes, sections };
}

/** Writes a parsed file. The caller reloads the page afterwards so every store reads the new values. */
export function applySettingsWrites(writes: Record<string, string | null>): boolean {
  try {
    for (const [k, v] of Object.entries(writes)) {
      if (v === null) localStorage.removeItem(k);
      else localStorage.setItem(k, v);
    }
    return true;
  } catch {
    return false;
  }
}

const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);

/**
 * Layouts in a settings file are added to the ones here (never replacing any). A file from before layouts existed (sidebar, gadgets,
 * Week sizes) becomes one layout, "Imported settings". The result is written as the layouts cache; the next load merges it to the server.
 */
function layoutWrites(prefs: Record<string, unknown>, sections: string[]): { writes: Record<string, string | null>; label: string } | null {
  const st = getLayoutStore();
  if (st.problem) return null; // the stored layouts could not be read: never write over them
  const own = [...st.doc.own];
  const writes: Record<string, string | null> = {};
  let active: string | null | undefined;
  const lay = prefs.layouts;
  if (isObj(lay) && Array.isArray(lay.own)) {
    const taken = [...own.map((l) => l.name)];
    const idMap = new Map<string, string>();
    for (const raw of lay.own) {
      const l = normalizeLayout(raw);
      if (!l || isStandardId(l.id)) continue;
      const same = own.find((o) => o.id === l.id);
      if (same && JSON.stringify(same) === JSON.stringify(l)) {
        idMap.set(l.id, l.id);
        continue;
      }
      const id = same ? newLayoutId() : l.id;
      idMap.set(l.id, id);
      const name = uniqueName(l.name, taken);
      taken.push(name);
      own.push({ ...copyLayout(l, name, id, l.updatedAt || new Date().toISOString()), rev: l.rev || 1 });
    }
    if (typeof lay.active === "string") active = idMap.get(lay.active) ?? (lay.active === "balanced" || lay.active === "focus" || lay.active === "wide" ? lay.active : undefined);
    if (isObj(lay.sizes)) {
      const sizes: Record<string, string> = {};
      for (const [k, v] of Object.entries(lay.sizes)) if (["small", "medium", "large"].includes(k) && typeof v === "string") sizes[k] = idMap.get(v) ?? v;
      writes[LAYOUT_KEYS.sizes] = JSON.stringify(sizes);
    }
  } else if (["sidebar items", "week view", "gadgets"].some((s) => sections.includes(s))) {
    const app = isObj(prefs.appearance) ? prefs.appearance : {};
    const nav = isObj(prefs.nav) ? prefs.nav : {};
    const gad = isObj(prefs.gadgets) ? prefs.gadgets : {};
    const col: Record<string, boolean> = isObj(gad.collapsed) ? (Object.fromEntries(Object.entries(gad.collapsed).filter(([, v]) => typeof v === "boolean")) as Record<string, boolean>) : {};
    const l: Layout = layoutFromLegacy(
      {
        nav: { order: strs(nav.order), hidden: strs(nav.hidden) },
        gadgets: { order: strs(gad.order), hidden: strs(gad.hidden), collapsed: col },
        sidebarMode: app.sidebar === "hover" || app.sidebar === "icons" ? app.sidebar : "always",
        dockMode: app.dock === "hover" || app.dock === "hidden" ? app.dock : "shown",
        week: isObj(prefs.week) ? (prefs.week as never) : {},
      },
      BALANCED,
      uniqueName("Imported settings", own.map((o) => o.name)),
      newLayoutId(),
      new Date().toISOString(),
    );
    own.push(l);
    active = l.id;
  } else return null;
  writes[LAYOUT_KEYS.cache] = JSON.stringify({ doc: { ...st.doc, own }, base: st.base, problem: null });
  if (active) writes[LAYOUT_KEYS.active] = active;
  return { writes, label: "layouts" };
}
