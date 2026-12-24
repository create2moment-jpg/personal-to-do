# Board saving: field-level merge, outbox and deletes

Boards are edited in several tabs, windows or devices at once, and the browser may close, crash or lose
the server at any time. The rule: **nothing the user typed is thrown away silently.**

## What a save sends

For each changed item the browser sends only the changed fields with the values those fields had when it
last read the server (`base_values`) and the item's revision then (`base`). A new item goes whole, without
`base`. Up to 500 items go in one request (the server accepts 2000); a larger change is sent as several
requests in one save, arrows and comments last so their ends already exist.

## The server's three-way merge (`ppos.application.boards.merge_fields`)

For every changed field: *base* = what the editor saw, *current* = what is stored, *new* = what it wants.

| Situation | Result |
|---|---|
| current == new | nothing to do |
| current == base | apply |
| position, size, stacking (x, y, w, h, z), colour changed on both sides | last writer wins |
| `style` | merged key by key; `votes` merged as a delta (current + new - base) so two people's votes add up |
| content (text, kind, card reference, arrow ends) changed on both sides | conflict on that item only: `409` with the server's item and the field names; nothing of that request is saved |
| item with a `base` that no longer exists | listed in `gone`, never re-created |
| no `base_values` (old client) | content on a stale revision conflicts; other fields last-writer-wins |

When a stale save merged with other edits, the response carries the merged items (`merged`) so the editor
shows the real state.

## What the browser does

- **Conflict:** the other version is shown and the user's version is kept in a copy next to it, with a
  toast ("Use mine instead" swaps them). Undo history is kept.
- **Deleted elsewhere:** "This item was deleted on another tab or device", with **Restore** and **Discard** (no close
  button; it stays until one is chosen, is kept in this browser per board, and is offered and announced again when the
  board opens). **Restore** checks the server's current board first and never does nothing silently:
  - not on the board: it comes back as typed;
  - back already with the same text: "Already restored";
  - back with other text (another device undid the delete, or restored it first): this tab's text is kept in a conflict copy
    next to it;
  - a comment or arrow whose item is gone too: its text becomes a note in the middle of the view.
  The saved copy is cleared only for what the server has confirmed; a failed save keeps it, retries by itself, and a second
  Restore reuses the items already made (no duplicates), also after a reload: before a copy or note is made, the board is
  checked for one with exactly that text. After a failed save the choice is offered again (a moment after the dismissed toast
  has left). The stash is never removed by age or because its board is gone: it stays until Restore or Discard (or the board is
  deleted for good). A board in the trash keeps its stash, which is offered again after the board is restored. If the browser's
  storage is full or blocked, nothing older is dropped; the user is told and can restore the items right away. The command menu
  refreshes `["boards"]` after making a board.
- **Limits:** the view and every new or moved item stay within +/-1,000,000 (`MAX_COORD`); an item the server still refuses
  for that reason is moved to the edge and saved again.
- **Board deleted elsewhere:** the board closes with a clear message. A deleted board is in the trash (`boards.deleted_at`), so
  saves to it answer 404 and change nothing; **Restore this board** brings it back and replays what was typed here through the
  normal merge, **Restore as a new board** re-uploads what is on screen. After a reload only
  the unsaved edits are known (this tab's copy, else the newest of a closed tab), and the screen says so; the words of an item the
  server does not take (`lib/boardRescue.ts`) come on stickies. The stored copy goes only when every unsaved edit has arrived, or by
  **Discard my changes**, which asks once; leaving keeps it. A page that was loaded after
  the delete asks "Recently deleted" for the title and the lock: a locked board becomes a new locked board, after the password. If
  that is not known (deleted for good, the list cannot be read) and a lock is set up, the screen says so and offers the locked
  board first. A readable copy from before the lock stays in the browser until its text is on a board or discarded, and the
  screen says that too. The lock is asked for whenever the
  board turns out to be gone and again when the button is pressed, and only ever turns from open to locked; the new board is made
  locked in one step (`POST /api/boards` with `locked`). If the browser takes no copy (full, blocked, too large) the page keeps the
  text like that of a locked board. A kept copy is announced when the screen is left and once at each start (`lib/boardReadable.ts`).
  No retry loop. Deleting is immediate on the server;
  Undo is a restore. Trashed boards are never purged by age, only by Delete forever / Empty.
- **Outbox:** while anything is unsaved, a copy (items plus their base copies) is kept in the browser's
  local storage, refreshed on every change (throttled), when the screen is left, and before the page closes.
  The next visit replays it through the same merge: newer edits made elsewhere are kept, items deleted
  elsewhere are not re-created, a text clash becomes a copy. "Restored your last edits" appears only when
  something really differed from the server. The outbox is removed as soon as a save completes.
- **A read that a save overtakes** (unlocking from the panel reads the board twice; a look for changes may be slow) is not
  applied: if a save of this screen was on its way or set off while the board was being read, it is read again
  (`BoardSync.overtaken`). Otherwise the screen could show the text from before the save.
- **Error screen / chunk errors:** the page never reloads itself while edits are unsaved or while the server
  is down.
- **Locked boards** are never written to browser storage. Their unsaved edits live in the page's memory only:
  - *The lock closes* (also in the middle of typing, or before a save): open text boxes are read first, then the unsaved edits
    are put aside (`pendingBox`) before the items are cleared. Unlocking loads the board and replays them through the normal merge.
  - *The board is left* (sidebar, address, Back, "All boards"; all the same, none of them asks): the page keeps the edits
    (`lib/boardHeld.ts`) and the closed screen goes on saving, again at once when the lock is opened anywhere. If they are still
    unsaved after a moment, a message says so, with **Open board** and **Discard**. Opening the board takes them back and replays them.
  - *The page is closed or reloaded* while anything waits: the browser asks first. This is the only way to lose them.
  - *The board is locked in another window* (`lib/lockSignal.ts`): this window removes its stored copy at once and keeps the edits
    in memory like any locked board, also when it has left the board and is still saving, or only has a copy from before a reload.
    "Lock now" in another window hides the board here at once.
  - Messages say "in this page", not "in this browser", for a locked board.

## Third-round additions

- **Outbox per tab:** `ppos-board-outbox:<board>:<tab>` (tab id from sessionStorage). A tab that opens the board replays
  the outboxes of tabs that are no longer alive (Web Lock `ppos-tab:<id>`, heartbeat fallback), under a 20 s lease so two
  tabs never replay the same one; an outbox is removed only after its own items were acknowledged.
- **Conflict handling uses the live editor state** at the time the 409 arrives; text typed in flight is re-queued. Arrow
  labels become a note at the arrow midpoint; "Use mine instead" applies the kept fields.
- **Undo is a field diff** (`boardHistory.ts`): it skips fields changed remotely and never deletes items another tab
  changed or created.
- **Poll vs save version:** the save response carries `base_version`; the client advances its poll version only when
  that equals its current one, so changes saved elsewhere are still fetched.
- **Tables merge per cell**; a lenient save without a base never overwrites an existing item's newer content.

## Fifth-round additions

- **An open text box never advances the base.** When a merged answer arrives while a sticky's text box or a table cell is
  open, the text under the editor stays as it is, and the item's base stays on the revision (and text) the editor started
  from, with the merged copy for every other field. What is typed there is then saved as a stale edit: the server three-way
  merges it (a table cell by cell) or answers 409, and the browser keeps the typed text in a copy next to the other tab's.
  It can never overwrite the other tab's text. (`BoardSync.reconcile`, `prior`.)
- **A drag or resize is undone alone.** Its undo step is built for the dragged ids and only their x, y, w and h
  (`geometryStep`), from where they were when the gesture began. Changes from other tabs that arrive during the gesture
  (merged saves, kept or restored items) are never part of it, so undoing the drag cannot revert them and the server's guard
  cannot be made to match them.
- **Deletes and what hangs on them.** Arrows and comments are deleted before what they hang on. The server
  (`_refuse_stale_deletes`) keeps an item (and returns it, with everything attached to it, in `kept`) when
  0. the request has a `delete_bases` field (every current client sends one, possibly empty) and no entry for it: the editor
     cannot have seen its current revision (undo re-created it locally, another device restored it). The browser keeps the
     last revision it knew of what it deleted (`deletedRev`, also written to the outbox) so undo and redo of a delete carry it;
     a request with no `delete_bases` field at all (scripts) deletes without a check;
  1. it was saved after the revision the editor saw (`delete_bases`), or
  2. an arrow or comment is attached to it that is not part of this delete (another tab added it: the editor never saw it), or
  3. an arrow or comment attached to it is kept (an edited one), and a kept arrow keeps both of its ends.
  Nothing in `kept` is ever deleted (the store's cascade only reaches ids that really are deleted). The browser shows the
  kept items, including the unseen arrows and comments, moves keyboard focus to the item, and says what happened;
  *Delete anyway* deletes them with the revisions it now has.
- **What blocks a delete.** Only a change to what an item *says*: text, kind, card reference, arrow ends, or something new
  attached to it. A move, a vote or a colour change made elsewhere does not: the browser sees that the kept copy has the same
  content as the copy it last saw (or as what this tab itself sent last, when an answer was lost) and sends the delete again
  at once with the new revision, with no message (at most twice in a row).
- **The browser's copy during a save.** `sending` (items and deletes, with the revision of each deleted item) is filled
  before "saving" is announced, so the copy written at that moment holds what is in flight; it is never written empty while a
  save is out. In-flight deletes are in it too.
- **Undo skipped by the server.** The save answer lists `skipped` (items of which an undo/redo patch was partly left alone
  because another tab changed that field); the browser says "Part of that step was not applied".
- The page-close (`keepalive`) save carries the undo guards (`expect`), like a normal save.
- Messages and *Delete anyway* belong to their board: they are dismissed when another board is opened.

## Cycle 8

- A `#ppos-bind=` secret from the address replaces a stored one only after `/api/pair/status` (sent with the new secret)
  says `bound: true`; the fragment is removed at once either way.
- The minimap frame is computed from the items only (padded 10%), so a click maps to the same board position every time.
