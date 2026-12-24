# Own keyboard shortcuts (B-159)

Settings, Shortcuts: every action with its key, the owner's own keys, conflicts said at once.

## One list

`apps/web/src/lib/actions.ts` is the only list: id, group, label, where it works (scope), default keys. The key handlers,
Settings, the shortcuts dialog, the command menu, the sidebar and the tooltips all read it (through `lib/keymap.ts`, which lays
the owner's keys over it). Actions of the command menu that had no key are in it too, with none.

Changeable: the app-wide keys, "go to", commands, task cards, notes list, boards, presenting, vault, settings search.
Fixed (listed, and known as conflicts): the note editor's formatting and line marks, moving around (arrows, Enter, Escape, Tab,
Space), undo, copy, paste, delete on boards, push-to-talk. Layout keys are changed under Layouts as before and are known here.

## How a key is written and compared

- A step is modifiers and a key; a shortcut is one step or two ("g v", the second within 0.9 s; in the recorder within 1.2 s).
- Without Ctrl, ⌘ or Alt it is compared by **what is typed** (`/`, `?`, `[`, also through AltGr on German and other layouts).
  With Alt it is compared by the physical key, because Alt (and ⌘ with Alt on a Mac) changes what is typed.
  Ctrl or ⌘ alone: by what is typed; the two count as the same ("Mod").
- A key without Ctrl, ⌘ or Alt never fires while typing in a field or the editor, or while composing.

## Refused, with the reason

Keys the app needs to move around or close (Escape, Tab, Enter, Space, arrows, Delete...), the browser's (new tab, close,
reload, tabs, address, F5, F11, F12, clipboard and undo, back and forward), the desktop's (Super, Ctrl+Alt+T...). An action's
own default is always allowed (the app already uses some of these where it is safe).

## Conflicts

Two actions clash when they work in the same place and their keys are equal, or one is the first step of the other. A new key
that clashes is not saved: the other action is named, with **Swap** (only when both ends are then free), **Take it** (the other
is left without a key) or **Choose again**. Fixed keys and layout keys can only be chosen again. Defaults that share a key on
purpose (`/` in settings and the vault) are not a clash.

## Stored

Workspace setting `shortcuts` (action id -> key, "" = no key), so it is in backups and exports; no migration. A save sends only
what changed (`shortcut_changes`, merged on the server), so two windows do not overwrite each other; "Reset all" sends an empty
map. Unknown ids are kept and ignored; a damaged or refused entry falls back to the default. A copy is kept in the browser so
the owner's keys work before the settings have loaded.

## Not changed

No default moves. The share view has no settings and keeps the defaults. An older version of the app cannot read a workspace
that has a setting it does not know (as with every new setting).
