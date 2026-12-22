# Boards: found, turned into work, and helped by the local model

What a board's ideas can become, and how the rest of the app finds them. The server side is built; the
board screens for the second and third part come later and only need the calls described here.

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
