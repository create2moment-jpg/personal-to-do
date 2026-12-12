import { clampZoom } from "./zoom";
import { sanitizeAppearance } from "./theme";
import { sanitizeNavPrefs } from "./navPrefs";
import { parsePrefs } from "./weekPrefs";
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
  return {
    format: SETTINGS_FORMAT,
    version: 1,
    exportedAt: now.toISOString(),
    prefs: {
      appearance: json(KEYS.appearance),
      zoom: zoom === null ? undefined : clampZoom(zoom),
      nav: json(KEYS.nav),
      week: json(KEYS.week),
      focus: get(KEYS.focus) === "1",
      gadgets: json(KEYS.gadgets),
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
  return { enabled: v.enabled === true, meetings: v.meetings !== false, meetingLead: lead, timeboxes: v.timeboxes !== false, dueToday: v.dueToday !== false };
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
      spread: m.spread !== false,
      beside: typeof m.beside === "string" ? m.beside : null,
    });
    for (const k of Object.keys(MISC_KEYS) as (keyof typeof MISC_KEYS)[]) writes[MISC_KEYS[k]] = raw[k];
    sections.push("view options");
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
