/**
 * Keyboard shortcuts for layouts, and the Share view's own one. Pure: what a key press is called, which combinations are taken by
 * the app, the browser or the desktop, and which layout has which.
 *
 * A combination is written "Alt+Shift+Digit1": the modifiers in this order (Ctrl, Alt, Shift, Meta), then `KeyboardEvent.code`,
 * the physical key. So it works whatever the keyboard layout types with Shift held.
 *
 * The defaults are Alt+Shift+1 to 9. Plain Alt+digit and Ctrl+digit switch browser tabs, Ctrl+Alt+1 to 6 are the note editor's
 * headings (and 0 is the zoom reset), Super is the desktop's: Alt+Shift+digit is free in Chrome, Firefox, GNOME, KDE and the app.
 */
import type { Layout, LayoutQuick } from "./layoutModel";

export type Quick = Record<string, LayoutQuick> | undefined;

/** Open the board on screen (or a new empty one) as a Share view. */
export const SHARE_COMBO = "Alt+Shift+KeyV";
/** Open or close the small window (the open note, else the Scratchpad). */
export const SMALL_COMBO = "Alt+Shift+KeyW";

interface Press {
  code: string;
  ctrlKey: boolean;
  altKey: boolean;
  shiftKey: boolean;
  metaKey: boolean;
  getModifierState?: (key: string) => boolean;
}

const MAIN_KEY = /^(Key[A-Z]|Digit[0-9]|F([1-9]|1[0-2]))$/;

/** The combination this key press is, or null (a modifier alone, AltGr typing a character, a key that cannot be a shortcut). */
export function comboOf(e: Press): string | null {
  if (!MAIN_KEY.test(e.code) || e.getModifierState?.("AltGraph")) return null;
  const mods = [e.ctrlKey && "Ctrl", e.altKey && "Alt", e.shiftKey && "Shift", e.metaKey && "Meta"].filter((m): m is string => !!m);
  return [...mods, e.code].join("+");
}

/** For showing with <Keys>: "Alt Shift 1". */
export function comboLabel(combo: string, apple = false): string {
  return combo
    .split("+")
    .map((p) => (p === "Meta" ? (apple ? "⌘" : "Super") : p.replace(/^(Key|Digit)/, "")))
    .join(" ");
}

const APP = "the app uses it";
const BROWSER = "the browser uses it";
const DESKTOP = "the Linux desktop uses it";
const table = (why: string, list: string): [string, string][] => list.split(" ").map((c) => [c, why]);
const RESERVED = new Map<string, string>([
  // the app and its editors
  ...table(APP, "Ctrl+Alt+Digit0 Ctrl+Alt+Digit1 Ctrl+Alt+Digit2 Ctrl+Alt+Digit3 Ctrl+Alt+Digit4 Ctrl+Alt+Digit5 Ctrl+Alt+Digit6 Ctrl+Alt+KeyC Ctrl+Alt+KeyV"),
  ...table(APP, "Alt+Shift+KeyM Alt+Shift+KeyF Ctrl+Shift+KeyH Ctrl+Shift+KeyX Ctrl+Shift+KeyL Ctrl+Shift+KeyE Ctrl+Shift+KeyZ Ctrl+Shift+KeyV Ctrl+Shift+KeyS Ctrl+Shift+Digit7 Ctrl+Shift+Digit8 Ctrl+Shift+Digit9"),
  ...table("it marks a line in a note", "Alt+Shift+KeyQ Alt+Shift+KeyD Alt+Shift+KeyU"),
  [SHARE_COMBO, "it opens the Share view"],
  [SMALL_COMBO, "it opens the small window"],
  // Chrome and Firefox
  ...table(BROWSER, "Ctrl+Shift+KeyA Ctrl+Shift+KeyB Ctrl+Shift+KeyC Ctrl+Shift+KeyI Ctrl+Shift+KeyJ Ctrl+Shift+KeyK Ctrl+Shift+KeyM Ctrl+Shift+KeyN Ctrl+Shift+KeyO Ctrl+Shift+KeyP Ctrl+Shift+KeyQ Ctrl+Shift+KeyR Ctrl+Shift+KeyT Ctrl+Shift+KeyW Ctrl+Shift+KeyY"),
  ...table(BROWSER, "Alt+Shift+KeyA Alt+Shift+KeyB Alt+Shift+KeyI Alt+Shift+KeyT"),
  // GNOME and KDE
  ...table(DESKTOP, "Ctrl+Alt+KeyT Ctrl+Alt+KeyL Ctrl+Alt+KeyD Ctrl+Alt+KeyK"),
  ...table(DESKTOP, Array.from({ length: 12 }, (_, i) => `Ctrl+Alt+F${i + 1}`).join(" ")),
]);

/** Why this combination cannot be a layout's shortcut (in words for the person), or null when it can. */
export function reservedReason(combo: string, apple = false): string | null {
  const parts = combo.split("+");
  const key = parts.pop() ?? "";
  if (!MAIN_KEY.test(key)) return "use a letter, a digit or F1 to F12";
  if (parts.includes("Meta") && !apple) return "the Super key belongs to the desktop";
  if (parts.length < 2) return "hold two of Ctrl, Alt and Shift with it, so that typing is left alone";
  if (parts.includes("Meta") && parts.includes("Shift") && /^Digit[345]$/.test(key)) return "the system takes screenshots with it";
  return RESERVED.get(combo) ?? null;
}

/**
 * The shortcut of every layout, in the order of the list. One that was set (or removed: "") is what counts; of the others, the
 * first nine have Alt+Shift+their place, unless another layout was given that combination.
 */
export function shortcutsOf(layouts: readonly Pick<Layout, "id">[], quick: Quick): Map<string, string> {
  const out = new Map<string, string>();
  const chosen = new Set<string>();
  for (const l of layouts) {
    const key = quick?.[l.id]?.key;
    if (key && !chosen.has(key)) {
      out.set(l.id, key);
      chosen.add(key);
    }
  }
  layouts.slice(0, 9).forEach((l, i) => {
    const combo = `Alt+Shift+Digit${i + 1}`;
    if (quick?.[l.id]?.key === undefined && !chosen.has(combo)) out.set(l.id, combo);
  });
  return out;
}

/** Why layout `id` cannot have `combo`: reserved, or another layout's. Null when it can. */
export function shortcutProblem(combo: string, id: string, layouts: readonly Pick<Layout, "id" | "name">[], quick: Quick, apple = false): string | null {
  const reserved = reservedReason(combo, apple);
  if (reserved) return `${comboLabel(combo, apple)}: ${reserved}.`;
  const shortcuts = shortcutsOf(layouts, quick);
  const other = layouts.find((l) => l.id !== id && shortcuts.get(l.id) === combo);
  return other ? `${comboLabel(combo, apple)} is the shortcut of “${other.name}”. Change or remove it there first.` : null;
}
