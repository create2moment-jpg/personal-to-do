# Share view: one board, nothing else (B-149)

For showing a board to other people without showing the rest of the app.

**What it is not.** It protects against looking, not against someone who can use the computer: the same browser, the same
workspace and the same permissions are behind it. In a video call share **the window**, not the whole screen; that is what keeps
the rest private. The computer's own notifications (also the app's reminders from the main window) are drawn by the system and
are not part of the window: turn on Do not disturb when sharing more than the window.

## How it works

- Opening: the board's **More** menu, Ctrl+K ("Share view: only this board", "Share view: new empty board"), or **Alt+Shift+V**
  (on a board: that board; elsewhere: a new board "Sketch <date time>"). What is on screen is saved first.
- A separate window (`?share=<board>`). When pop-ups are blocked, this tab becomes the view. The tab remembers it
  (sessionStorage), so Back, a reload or a typed address bring the view again, not the app.
- It is an **allow-list**: `main.tsx` mounts `ShareApp` instead of `App`. `ShareApp` mounts one `BoardCanvas` with its own bar
  (find, present, slides, Draw with words, blur cards, full screen, Close). Nothing of `App` exists in that page.
- F is full screen (the frame tool is still in the tool bar).
- Leaving: close the window. A tab that became the view has **End share view**, which asks once.
- Locked boards: the view shows nothing while locked and asks for no password. Unlock in the main window. In a tab that became
  the view, end it first.

## What was checked

| Could show something private | In the share view |
| --- | --- |
| Sidebar, right panel, widgets, other tabs, More menu, mobile bar | not mounted |
| Command menu (Ctrl+K), search, quick capture, shortcut help, `g` chords, scratchpad, layout shortcuts | not mounted; the keys do nothing |
| Browser's own search, history, bookmarks (Ctrl+K, E, H, J, O, D, L, P) | held back where the browser allows a page to |
| Card picker (tasks and notes), mind map of a note, Turn into, Ideas | not mounted; Insert holds only icons and the kanban (the icon search shows no "last used" there) |
| `[[` suggestions, mentions | the board's text box has none |
| Comments and their pins, adding one | hidden |
| Speaker notes in the slide list | no notes button or field |
| Presenter window | opens only when asked (S or its button), as a window of its own |
| Task and note cards on the board | shown, as they were placed there; **Blur cards** takes their words out of the page |
| Links from items to the note or task made from them | not drawn |
| Double click or Enter on a card | "Cards open in your main window" |
| Web links in a text | plain underlined text; nothing opens |
| Toasts, reminders, recovery and "not saved" offers of other parts, backup notices | not mounted; the connection banner says only what stops the work |
| Text deleted elsewhere and kept by this browser ("Restore / Discard") | offered in the main window only |
| Tab title | "Share view" (the app has no favicon badge) |
| Changed address, Back, reload | the view again |
| Unlock dialog | none |
| Error screens | no error text |
| Export and its file names, recent files of the file chooser | no export and no file chooser; paste or drop a picture |
| Board list, names of other boards, "All boards", deleted boards | not there |
| Requests | only pairing state, health, lock, local AI state and this board |

Known limits: the browser's own bars and menus are not the page's to close. The answer for a board also carries the title of a
note that an item was made into; it is not drawn. A picture pasted into the board is whatever is on the clipboard.

Tests: `apps/web/e2e/share-view.spec.ts` walks through the table with private words (all starting with "Zqx") in tasks, notes,
meetings, people, projects, comments, speaker notes and another board, and checks the page, its field values, its title and its
requests.
