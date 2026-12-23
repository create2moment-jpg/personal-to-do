# Boards: found, turned into work, and helped by the local model

What a board's ideas can become, and how the rest of the app finds them: the calls, and the screens on a board
(at the end).

## Boards in the Assistant and in search by meaning (B-061)

- **One item is one source.** Every sticky, text, shape, frame, arrow label, comment and table with words is
  found on its own: kind `board`, id and link `boards/<board id>~<item id>`, title "Board › first words". The
  text says which kind of item it is, in which frame and on which board, so an answer can be checked. When
  only the board's name matches, the board as a whole is the source (no item in the link). A card is left out:
  its task or note is a source itself.
- At most three items of one board are among the sources, so a full board never hides the notes.
- **Opening a source** goes to `#/boards/<board>~<item>`. `components/boardAt.tsx` moves the board's saved view
  to the item, opens the board and gives the item the focus. The board screen itself knows nothing about it.
- **Locked and deleted boards never appear**, not even by name. Locking or deleting removes their vectors in the
  same transaction, and every search reads the words from live, unlocked boards only, so an old vector can never
  show anything.
- **Indexing stays out of the way.** A save only leaves a mark. When a board has been quiet for 20 seconds (or
  3 minutes after the first change while edits keep coming) its new and changed items are embedded on the
  background worker, 16 at a time, with no transaction open while the model works. What a board says is worked out
  before the write lock is taken; with it, only the board's state is compared (live, not locked, same version), so
  even a very big board never holds up saving. A board that keeps changing meanwhile waits until it is quiet. Moving an item costs nothing: its words are the same,
  unless it moved to another frame.
- **After a restore** all of the index is compared with the restored data; during the restore nothing is written to it.
  Imported boards, boards back from the trash and unlocked boards are indexed like edited ones.
- Without an embedding model the words are still found; nothing runs in the background.
- The scratchpad and the vault are not sources. A new kind of text is invisible to AI until it is added to
  `AssistantService._corpus` on purpose.

## Ideas become work (B-059)

All calls are `POST /api/boards/{board id}/outcomes/…`. The exact fields are in the pydantic models of
`apps/api/ppos_api/routes/board_outcomes.py` and in the API docs page of the running app.

| Call | Sends (besides `key`) | Makes |
|---|---|---|
| `tasks` | `items: [{id, base?, title?, day?, minutes?}]`, `project_id` or `new_project`, `parent_id` or `new_parent {kind: epic or story, title, parent_id?}`, `tags`, `allow_locked` | a task per item; each item becomes the live card of its task, in its place |
| `note` | `frame_id` or `item_ids`, `title?`, `project_id?`, `tags`, `link_board`, `allow_locked` | a note; the frame, or each chosen item, gets a small link to it (`made_note` in its `style`) |
| `mindmap` | `note_id`, `x?`, `y?`, `levels` (1 to 12), `headings_only`, `allow_locked` | joined stickies, right of what is on the board |
| `/api/boards/outcomes/mindmap-plan` | `note_id`, `levels`, `headings_only` (no `key`) | nothing: the branches the mind map would have |
| `themes`, `ideas`, `summary` | what the person approved of a proposal (see below) | frames with the stickies moved in; stickies; a note |
| `/api/boards/outcomes/undo` | `undo` (the token in the answer; no `key`) | nothing: takes one call's work back |

**All or nothing.** Each call is one transaction. One item that is gone, empty or of the wrong kind refuses the whole
call, and no task, project, epic or card is left behind.

**Safe to repeat.** The client makes up a `key` (a UUID) per user action and sends the same one again when no answer came.
It then gets what the first call made, with `repeated: true`. The ids of everything made are derived from the key, so
this also works after the app was restarted. The same key with another request, or after an undo, is a 409, and so is a
key whose work was all removed since. The history keeps a hash of the key and of the request for this, never the words.

**Undo.** Takes back what is still exactly as it was made, and lists the rest in `kept` with a reason to show.
- Tasks and notes go to the trash, so even this can be reversed. One stays when it was edited, or when **anything** else
  mentions it, by id or by a `[[title]]` link: another board, a note, a goal, a plan, a dependency, a subtask, also from
  the trash. A task also stays when its card was changed, removed or commented on.
- To find mentions, every table is looked at (`infrastructure/sqlite_references.py`, with a short list of tables that do
  not count, such as the history). A table added later counts by itself. A link inside a locked text cannot be read; then
  the note goes to the trash, where it can be brought back.
- The small link to a note is not a mention, and goes with the note. When the item had one to an earlier note, that one
  comes back.
- A card turns back into its sticky with all its words. A new place, colour or vote it got meanwhile stays.
- A new project, epic or story goes only when it is unchanged and nothing else mentions it. Projects have no trash, so
  in doubt the project stays.
- New stickies and frames go unless they were changed, hold something else, or somebody's arrow or comment is on them.
- A sticky that was moved into a theme goes back, unless it was moved, edited or pinned since. When the frame of a theme
  stays, the stickies in it stay with it.
- It works for the last 50 calls while the app runs, not after a restart or a restored backup (`undo` is then null or
  a 404). Undoing twice gives the same answer. A board in the trash must come back first (404).

**Words are never lost.** A task's description holds the sticky's full text whenever the title is not all of it. The note
says in `left_out` how many pictures, drawings and loose arrows it could not copy, the mind map how many lines were
not headings or lists (`text`) or were below `levels` (`deeper`). Show these numbers. A frame's name too long for a
title is written out in full at the top of the note. A point of a mind map longer than 200 characters is shortened on its sticky, which links to
the note (as the middle sticky does). A mind map holds 150 branches; a bigger outline is refused, and the screen offers
the headings only. The link that ties a line to a task and embedded pictures are left out.

**How a frame becomes a note.** Reading order is row by row. A frame inside the frame is a heading, an item an arrow
points at is indented below the item it comes from (with the arrow's label), tables stay tables, comments follow their
item, cards show their task or link to their note. An item belongs to a frame when its middle is inside, as in the editor.

**Locked boards and notes.** Their text would be copied into something that is not locked, so the call is refused
(422) until it says `allow_locked: true`. Ask the person first. The lock must be open too (423). A mind map on a
locked board needs no question: its text is encrypted there. For work made from a locked board, the history leaves out
the titles. The tasks and notes themselves are ordinary ones, and changing or deleting them later is recorded as usual.

**`base`** is the item's `updated_at` as the screen shows it. When the item changed since, the call is refused (409).
Save pending board edits before calling, then reload the board: its version goes up by one.

## Brainstorm helper (B-060)

The owner's local model proposes, the owner decides. `POST /api/boards/{board id}/brainstorm/…` with a `frame_id`, or
`item_ids`, or neither (the whole board). These calls never change the board or make a note.

| Call | Answer | To approve, send to |
|---|---|---|
| `themes` | `themes: [{name, item_ids}]`, and `ungrouped` items that fit nowhere | `outcomes/themes` |
| `ideas` (`count`, 1 to 12) | `ideas: [{text, item_ids}]`: the items it builds on, may be empty | `outcomes/ideas` |
| `summary` | `title`, `points: [{text, item_ids, flag}]`, `dropped: [{text, reason}]` | `outcomes/summary` |

Every answer also has `model`, `sources` (number, item and the words the model saw), `read`, `not_read` and `shortened`.
Say it when `not_read` or `shortened` is not 0: the proposal then does not cover everything. At most 150 items and 12,000
characters are shown to the model, in reading order, 400 characters per item.

**No invented sources.** The model gets numbered items and answers with numbers. A summary point that names no item, or
one that does not exist, is left out and listed in `dropped`. A figure found in none of its items stays, with a
`flag` to show next to it. Made-up numbers in themes and ideas are ignored, and ideas already on the board are left
out. **Only figures are checked.** A name, a decision or an opinion the model made up is not noticed, so the screen must
say "Check names and decisions yourself: only numbers are compared with the stickies" next to a summary. Pictures and
`[[links]]` in a point are written as plain words. The person may edit any text before approving. The note made from a summary numbers its points and quotes the
items below, as they read at that moment.

**What the model never sees:** locked boards (422, also while the lock is open), cards of locked notes, and cards of
deleted work. If the board, or a note or task on it, is locked or deleted while the model works, the answer is thrown
away (422, or 404 for a deleted board). Pinned items are not offered for themes, because they must not move.

**No model, no fallback.** With local AI off the answer is 503 with "Local AI is off — turn it on in Settings → Local
AI." An answer that cannot be read is a 502 and changes nothing. The prompts are in `prompts/15_boards/`. A sticky's
text is given as material only, and since nothing is applied without approval, instructions hidden in a sticky
cannot do anything by themselves.

**Applying** follows the rules above: a `key`, all or nothing, and an undo. Themes become frames right of the board's
content, with the stickies moved in. Undo moves back the ones that have not been moved again.

## The screens on a board

Everything is in `apps/web/src/components/board/outcome/`. The rest of the board only shows it: a button in the selection
toolbar, one in the top bar, an entry under Insert, the dialog, the panel, and the small link on an item.

- **Turn into…** (`TurnInto.tsx`, the rules in `model.ts`). A chosen frame stands for what is in it. A title starts as the first line
  of the item; the task keeps all the words. Time starts at the estimate for new tasks in Settings (30 minutes), the day is empty.
- **Before anything is made** the board's pending edits are saved; if that fails, nothing is made. An item that changed since the
  preview (409) is shown again with its new words, and titles the person wrote stay.
- **A lost answer** is asked for once more with the same `key`, and so is the same request pressed again (`calls.ts`).
- **Locked board:** a line says that the result is not locked, with a box to tick. The button works only then, and the box is empty
  each time.
- **Undo** is in the message (15 seconds) and works after leaving the board too. Its answer shows what stays and why. When it fails,
  the message comes back with the reason. The board's own Ctrl+Z starts anew after such a step, as half of it could come back.
- **Ideas** (`IdeasPanel.tsx`) works on the chosen frame, on two or more chosen items, or on the whole board. Asking again
  replaces suggestions, but never one the person changed. Leaving a changed one can be undone.
- **Previews and suggestions live in the page's memory** (`store.ts`), never in the browser's storage, because a board may be
  locked. They stay when the board is closed. Closing or reloading the page asks first when something written is in them.
- **The small link** shows only while the note or task exists.
- **Under an epic or story** (tasks and project): none, one that exists (search; shown as project › … › title) or a new one.
  Picking one in the plain tasks case also picks its project, which stays changeable.
- **Mind map** (`MindMap.tsx`), from a note (the board is chosen there, or a new one made on confirming) or from a board
  (the note is chosen there). The preview comes from the server, so it is what is made. The new-board case: an Undo takes
  the map back and leaves the empty board.
