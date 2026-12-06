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
- **Deleted elsewhere:** "This item was deleted on another tab or device", with **Restore**.
- **Board deleted elsewhere:** the board closes with a clear message; **Restore as a new board** re-uploads
  what is on screen. No retry loop. Opening a board during its 8 second delete window cancels the delete.
- **Outbox:** while anything is unsaved, a copy (items plus their base copies) is kept in the browser's
  local storage, refreshed on every change (throttled), when the screen is left, and before the page closes.
  The next visit replays it through the same merge: newer edits made elsewhere are kept, items deleted
  elsewhere are not re-created, a text clash becomes a copy. "Restored your last edits" appears only when
  something really differed from the server. The outbox is removed as soon as a save completes.
- **Error screen / chunk errors:** the page never reloads itself while edits are unsaved or while the server
  is down.
- Locked boards are never written to local storage.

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
