/**
 * The one list of actions that have, or can have, a keyboard shortcut (B-159). The key handlers, Settings → Shortcuts, the
 * shortcuts dialog, the command menu and the tooltips all read it, through ./keymap which lays the owner's keys over it.
 */
import { EDITOR_KEYS } from "../components/editor/editorKeys";
import { ALL_NAV, GOTO_KEYS } from "./nav";
import { MOD } from "./platform";
import { DARK_PALETTES } from "./theme";

/** Where a key works. "app" works over the others; present, board, vault ... each only in their own place. */
export type Scope = "app" | "editor" | "capture" | "task" | "notes-list" | "board" | "present" | "vault" | "settings" | "project";

export interface Action {
  id: string;
  group: string;
  label: string;
  scope: Scope;
  /** The keys it comes with (none: it can be given one). The first is the one saved and shown; further ones are spare keys. */
  keys: string[];
}

const make = (group: string, scope: Scope, rows: [string, string, ...string[]][]): Action[] => rows.map(([id, label, ...keys]) => ({ id, group, label, scope, keys }));

const SIDEBAR = "Sidebar: pin / unpin (Show on hover) or collapse to icons";

export const ACTIONS: Action[] = [
  ...make("Everywhere", "app", [
    ["app.palette", "Command menu / search", "Mod+k"],
    ["app.search", "Search (same menu)", "/"],
    ["app.capture", "Quick capture", "c"],
    ["app.scratch", "Scratchpad: open / close (over any page)", "Alt+KeyP"],
    ["app.scratch2", "Scratchpad: open / close (second key)", "Ctrl+Backquote"],
    ["app.help", "Keyboard shortcuts", "?"],
    ["app.speak", "Speak instead of typing (hold)", "Mod+Shift+Space"],
    ["app.zoom-in", "Zoom in", "Mod+Alt+Equal"],
    ["app.zoom-out", "Zoom out", "Mod+Alt+Minus"],
    ["app.zoom-reset", "Reset zoom to 100%", "Mod+Alt+Digit0"],
    ["app.week-focus", "Week: focus mode (hide sidebar, gadgets, Topics)", "\\"],
    ["app.sidebar", SIDEBAR, "["],
    ["app.dock", "Gadgets on the right: fold / unfold", "]"],
    ["app.share", "Share view: only the open board (elsewhere: a new empty board)", "Alt+Shift+KeyV"],
    ["app.small", "Small window: the open note, else the Scratchpad (again: close)", "Alt+Shift+KeyW"],
  ]),
  ...make("Everywhere", "capture", [["capture.understand", "Understand plain language in capture", "Mod+i"]]),
  ...make("Everywhere", "editor", [["note.version", "New version of note", "Mod+s"]]),
  // one table of letters for the nav and for these
  ...make("Go to", "app", Object.entries(GOTO_KEYS).map(([key, view]) => [`go.${view}`, `Go to ${ALL_NAV.find((n) => n.id === view)?.label ?? view}`, `g ${key}`])),
  ...make("Commands", "app", [
    ["cmd.new-meeting", "New meeting"],
    ["cmd.new-recurring-meeting", "New recurring meeting"],
    ["cmd.new-idea", "New idea"],
    ["cmd.voice-note", "Voice note"],
    ["cmd.log-call", "Log a call"],
    ["cmd.paste-screenshot", "Paste a screenshot"],
    ["cmd.picture-file", "Picture from a file"],
    ["cmd.checklists", "Checklists"],
    ["cmd.tidy", "Tidy the Inbox"],
    ["cmd.move-note", "Move this note to…"],
    ["cmd.draw", "Draw a diagram (on a board)"],
    ["cmd.scratch-small", "Scratchpad in a small window"],
    ["cmd.new-vault-entry", "New vault entry"],
    ["cmd.lock-vault", "Lock the vault"],
    ["cmd.open-points", "Go to open points"],
    ["cmd.marks", "Go to marks"],
    ["cmd.updates", "Check for updates"],
    ["cmd.commands", "Commands…"],
    ["cmd.lock-app", "Lock now"],
    ["cmd.edit-layout", "Edit layout"],
    ["cmd.layouts", "Layouts settings"],
    ["cmd.sidebar-settings", "Sidebar settings"],
    ["cmd.sidebar-always", "Sidebar: always shown"],
    ["cmd.sidebar-hover", "Sidebar: show on hover"],
    ["cmd.sidebar-icons", "Sidebar: icons only"],
    ["cmd.dock-shown", "Right dock: always shown"],
    ["cmd.dock-hover", "Right dock: show on hover"],
    ["cmd.dock-hidden", "Right dock: hidden"],
    ["cmd.theme-light", "Light theme"],
    ["cmd.theme-dark", "Dark theme"],
    ["cmd.theme-system", "System theme"],
    ...Object.entries(DARK_PALETTES).map(([key, p]): [string, string] => [`cmd.palette-${key}`, `Dark palette: ${p.label}`]),
  ]),
  ...make("Project page", "project", [
    ["project.previous", "Project page: previous project", ","],
    ["project.next", "Project page: next project", "."],
  ]),
  ...make("Tasks", "task", [
    ["task.done", "Complete focused task (any list)", "x"],
    ["task.progress", "Focused task: in progress / planned", "i"],
    ["task.blocked", "Focused task: blocked / planned", "b"],
    ["task.bullet", "Focused task: add a bullet", "."],
  ]),
  ...make("Notes list", "notes-list", [
    ["list.select", "Notes list: select a note", "x"],
    ["list.move", "Notes: move the note or folder to…", "m"],
  ]),
  ...make("Boards", "board", [
    ["board.tool.select", "Board: select tool", "v"],
    ["board.tool.hand", "Board: pan tool", "h"],
    ["board.tool.sticky", "Board: sticky note tool", "s"],
    ["board.tool.text", "Board: text tool", "t"],
    ["board.tool.shape", "Board: shape tool", "r", "o"],
    ["board.tool.frame", "Board: frame tool", "f"],
    ["board.tool.connector", "Board: arrow tool", "l"],
    ["board.tool.pen", "Board: pen tool", "p"],
    ["board.tool.table", "Board: table tool", "b"],
    ["board.sticky", "Board: new sticky note here", "n"],
    ["board.slides", "Board: slides list", "Shift+f"],
    ["board.fit", "Board: fit everything", "Shift+1"],
    ["board.zoom-in", "Board: zoom in", "+", "="],
    ["board.zoom-out", "Board: zoom out", "-"],
    ["board.room", "Board: make room (hold)", "m"],
    ["board.find", "Board: find", "Mod+f"],
    ["board.select-all", "Board: select all", "Mod+a"],
    ["board.group", "Board: group", "Mod+g"],
    ["board.ungroup", "Board: ungroup", "Mod+Shift+g"],
    ["board.duplicate", "Board: duplicate", "Mod+d"],
    ["board.copy-look", "Board: copy the look", "Mod+Alt+KeyC"],
    ["board.paste-look", "Board: paste the look", "Mod+Alt+KeyV"],
    ["board.copy-picture", "Board: copy as picture", "Mod+Shift+c"],
  ]),
  ...make("Presenting", "present", [
    ["present.grid", "Presenting: all slides", "g"],
    ["present.presenter", "Presenting: presenter window", "s"],
    ["present.fullscreen", "Presenting: full screen", "f"],
    ["present.black", "Presenting: black screen", "b"],
    ["present.pointer", "Presenting: pointer", "p"],
    ["present.zoom", "Presenting: zoom in on an item", "z"],
    ["present.draw", "Presenting: draw on the slide", "d"],
  ]),
  ...make("Vault", "vault", [
    ["vault.search", "Vault: search", "/"],
    ["vault.new", "Vault: new entry", "Alt+KeyN"],
    ["vault.lock", "Vault: lock now", "Alt+KeyL"],
    ["vault.copy", "Vault: copy the password or key", "Mod+c"],
    ["vault.user", "Vault: copy the user name", "Mod+b"],
    ["vault.save", "Vault: save the entry", "Mod+s"],
  ]),
  ...make("Settings", "settings", [
    ["settings.search", "Settings: search", "/"],
    ["settings.search2", "Settings: search (second key)", "Mod+f"],
  ]),
];

export const ACTION = new Map(ACTIONS.map((a) => [a.id, a]));

/** Keys that are not changed here, as written for the reader. */
export const FIXED_ROWS: [string, string][] = [
  ["Open focused task", "↵"],
  ["Pick up / drop task (keyboard)", "Space"],
  ["Move picked-up task", "← ↑ → ↓"],
  ["Save capture, keep open", `${MOD} ↵`],
  ["Close panel (saves what you typed)", "Esc"],
  ["Prompt Book: previous / next page", "← →"],
  ...EDITOR_KEYS,
  ["Settings: back to the category list (narrow screens)", "Esc"],
  ["Vault: previous / next entry", "↑ ↓"],
  ["Vault: open the entry", "↵"],
];

/** The same fixed keys as far as another action could take them: known, so that it is said. */
export const FIXED_KEYS: { label: string; scope: Scope; keys: string[] }[] = [
  ...(
    [
      ["Note: bold", "Mod+b"],
      ["Note: italic", "Mod+i"],
      ["Note: underline", "Mod+u"],
      ["Note: strikethrough", "Mod+Shift+x"],
      ["Note: highlight", "Mod+Shift+h"],
      ["Note: align left", "Mod+Shift+l"],
      ["Note: align centre", "Mod+Shift+e"],
      ["Note: clear the formatting", "Mod+\\"],
      ["Note: block menu", "Alt+Shift+KeyM"],
      ["Note: fold the section", "Alt+Shift+KeyF"],
      ["Note: table menu", "Alt+Shift+KeyT"],
      ["Note: mark as important", "Alt+Shift+KeyI"],
      ["Note: mark as a question", "Alt+Shift+KeyQ"],
      ["Note: mark as a decision", "Alt+Shift+KeyD"],
      ["Note: mark to follow up", "Alt+Shift+KeyU"],
      ["Note: find in it", "Mod+f"],
      ["Note: replace", "Mod+h"],
      ["Note: toolbar of the selected text", "Alt+F10"],
      ...[0, 1, 2, 3, 4, 5, 6].map((n): [string, string] => [n ? `Note: heading ${n}` : "Note: plain text", `Mod+Alt+Digit${n}`]),
      ...[7, 8, 9].map((n): [string, string] => ["Note: list", `Mod+Shift+${n}`]),
    ] as [string, string][]
  ).map(([label, key]) => ({ label, scope: "editor" as const, keys: [key] })),
];
