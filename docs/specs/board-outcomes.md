# Boards: found, turned into work, and helped by the local model

What a board's ideas can become, and how the rest of the app finds them. The server side is built; the
board screens for the other parts come later and only need the calls described here.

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
  background worker, 16 at a time, with no transaction open while the model works. A vector is stored only if the
  text is still there, unlocked and unchanged at that moment. Moving an item costs nothing: its words are the same,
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
| `tasks` | `items: [{id, base?, title?}]`, `project_id` or `new_project`, `parent_id` or `new_parent {kind: epic or story, title, parent_id?}`, `tags`, `allow_locked` | a task per item; each item becomes the live card of its task, in its place |
| `note` | `frame_id` or `item_ids`, `title?`, `project_id?`, `tags`, `link_board`, `allow_locked` | a note; the board does not change |
| `mindmap` | `note_id`, `x?`, `y?`, `levels` (1 to 12), `allow_locked` | joined stickies, right of what is on the board |
| `themes`, `ideas`, `summary` | what the person approved of a proposal (see below) | frames with the stickies moved in; stickies; a note |
| `/api/boards/outcomes/undo` | `undo` (the token in the answer; no `key`) | nothing: takes one call's work back |

**All or nothing.** Each call is one transaction. One item that is gone, empty or of the wrong kind refuses the whole
call, and no task, project, epic or card is left behind.

**Safe to repeat.** The client makes up a `key` (a UUID) per user action and sends the same one again when no answer came.
It then gets what the first call made, with `repeated: true`. The ids of everything made are derived from the key, so
this also works after the app was restarted. The same key with another request, or after an undo, is a 409. After a
restart, new stickies that have all been deleted meanwhile cannot be told from ones never made, and are made again.

**Undo.** Takes back what is still exactly as it was made, and lists the rest in `kept` with a reason to show.
- Tasks and notes go to the trash, so even this can be reversed. A task stays when it was edited, planned, linked, given a
  subtask or a dependency, or when its card was changed or removed.
- A card turns back into its sticky with all its words. A new place, colour or vote it got meanwhile stays.
- A new project, epic or story goes only when it is unchanged and nothing else is in it.
- New stickies and frames go unless they were changed, hold something else, or somebody's arrow or comment is on them.
- It works for the last 50 calls while the app runs, not after a restart or a restored backup (`undo` is then null or
  a 404). Undoing twice gives the same answer. A board in the trash must come back first (404).

**Words are never lost.** A task's description holds the sticky's full text whenever the title is not all of it. The note
says in `left_out` how many pictures, drawings and loose arrows it could not copy, the mind map how many lines were
not headings or lists (`text`) or were below `levels` (`deeper`). Show these numbers.

**How a frame becomes a note.** Reading order is row by row. A frame inside the frame is a heading, an item an arrow
points at is indented below the item it comes from (with the arrow's label), tables stay tables, comments follow their
item, cards show their task or link to their note. An item belongs to a frame when its middle is inside, as in the editor.

**Locked boards and notes.** Their text would be copied into something that is not locked, so the call is refused
(422) until it says `allow_locked: true`. Ask the person first. The lock must be open too (423). A mind map on a
locked board needs no question: its text is encrypted there.

**`base`** is the item's `updated_at` as the screen shows it. When the item changed since, the call is refused (409).
Save pending board edits before calling, then reload the board: its version goes up by one.
