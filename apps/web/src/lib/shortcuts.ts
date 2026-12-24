/** The list of shortcuts as label and keys: the owner's ones, for the `?` dialog; the defaults, for the settings search. */
import { ACTIONS, FIXED_ROWS } from "./actions";
import { keyText } from "./keys";
import { keyLabel } from "./keymap";
import { IS_APPLE } from "./platform";

/** Every action and fixed key, with the keys they come with ("" for none). */
export const SHORTCUTS: [string, string][] = [...ACTIONS.map((a): [string, string] => [a.label, keyText(a.keys[0] ?? "", IS_APPLE)]), ...FIXED_ROWS];

/** What has a key now. */
export const currentShortcuts = (): [string, string][] => [...ACTIONS.map((a): [string, string] => [a.label, keyLabel(a.id)]).filter(([, k]) => k), ...FIXED_ROWS];

/** A label as an id: lower-case words joined by hyphens. */
export const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
/** The settings row id of one shortcut (unique, registered for search and jump-to-row). */
export const shortcutRowId = (label: string) => `kbd-${slug(label)}`;
