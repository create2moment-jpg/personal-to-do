import { EDITOR_KEYS } from "../components/editor/editorKeys";
import { ALL_NAV, GOTO_KEYS } from "./nav";
import { MOD } from "./platform";

/** The one list of keyboard shortcuts: the `?` dialog and Settings → Keyboard both read it, so neither can drift. */
export const GLOBAL: [string, string][] = [
  ["Command menu / search", `${MOD} K`],
  ["Search (same menu)", "/"],
  ["Quick capture", "C"],
  ["Scratchpad: open / close (over any page)", "Alt P"],
  ["Scratchpad: the same, with Ctrl and the key left of 1", "Ctrl + key left of 1"],
  ["Understand plain language in capture", `${MOD} I`],
  ["Keyboard shortcuts", "?"],
  ["Zoom in", `${MOD} Alt =`],
  ["Zoom out", `${MOD} Alt -`],
  ["Reset zoom to 100%", `${MOD} Alt 0`],
  ["Week: focus mode (hide sidebar, gadgets, Topics)", "\\"],
  ["Sidebar: pin / unpin (Show on hover) or collapse to icons", "["],
  ["Share view: only the open board (elsewhere: a new empty board)", "Alt Shift V"],
  ["Small window: the open note, else the Scratchpad (again: close)", "Alt Shift W"],
];

export const TASKS: [string, string][] = [
  ["Open focused task", "↵"],
  ["Complete focused task (any list)", "X"],
  ["Pick up / drop task (keyboard)", "Space"],
  ["Move picked-up task", "← ↑ → ↓"],
  ["Speak instead of typing: hold (note, Scratchpad, capture)", "Ctrl Shift Space"],
  ["Save capture, keep open", `${MOD} ↵`],
  ["Close panel (saves what you typed)", "Esc"],
  ["Prompt Book: previous / next page", "← →"],
  ["New version of note", `${MOD} S`],
  ["Notes list: select a note / move it to…", "X / M"],
  ...EDITOR_KEYS,
  ["Notes: move the focused folder to…", "M"],
];

// Generated from the same table the G chords use, so the list can't drift from what works.
export const GO_TO: [string, string][] = Object.entries(GOTO_KEYS).map(([key, view]) => [`Go to ${ALL_NAV.find((n) => n.id === view)?.label ?? view}`, `G ${key.toUpperCase()}`]);

export const SETTINGS_KEYS: [string, string][] = [
  ["Settings: search", `/ or ${MOD} F`],
  ["Settings: back to the category list (narrow screens)", "Esc"],
];

export const VAULT_KEYS: [string, string][] = [
  ["Vault: search", "/ or just type"],
  ["Vault: previous / next entry", "↑ ↓"],
  ["Vault: open the entry", "↵"],
  ["Vault: copy the password or key", `${MOD} C`],
  ["Vault: copy the user name", `${MOD} B`],
  ["Vault: save the entry", `${MOD} S`],
  ["Vault: new entry", "Alt N"],
  ["Vault: lock now", "Alt L"],
];

export const SHORTCUT_GROUPS: { title: string; items: [string, string][] }[] = [
  { title: "Everywhere", items: GLOBAL },
  { title: "Go to", items: GO_TO },
  { title: "Tasks and panels", items: TASKS },
  { title: "Settings", items: SETTINGS_KEYS },
  { title: "Vault", items: VAULT_KEYS },
];

export const SHORTCUTS: [string, string][] = [...GLOBAL, ...GO_TO, ...TASKS, ...SETTINGS_KEYS, ...VAULT_KEYS];

/** A label as an id: lower-case words joined by hyphens. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The settings row id of one shortcut (unique, registered for search and jump-to-row). */
export const shortcutRowId = (label: string) => `kbd-${slug(label)}`;
