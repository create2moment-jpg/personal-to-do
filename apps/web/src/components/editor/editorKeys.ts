import { MOD } from "../../lib/platform";

/** The note editor's own keys, for the list of shortcuts (kept apart from the editor so that list does not load it). */
export const EDITOR_KEYS: [string, string][] = [
  ["Note: move the block or list item up / down", "Alt Shift ↑ ↓"],
  ["Note: block menu (turn into, duplicate, delete)", "Alt Shift M"],
  ["Note: highlight the selected text", `${MOD} Shift H`],
  ["Note: underline / strikethrough", `${MOD} U / ${MOD} Shift X`],
  ["Note: align left / centre", `${MOD} Shift L / E`],
  ["Note: clear the formatting", `${MOD} \\`],
  ["Note: fold or unfold the section", "Alt Shift F"],
  ["Note: go to the toolbar of the selected text", "Alt F10"],
];
