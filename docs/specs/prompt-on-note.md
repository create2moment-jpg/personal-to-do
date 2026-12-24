# A saved prompt on the open note, and templates that ask (B-134)

## Running a prompt

- **Where:** the note's *Improve* menu, `Ctrl/⌘+K` → *Run a prompt on this note…*, or `/` → *Run a prompt*.
- **Which:** any page of the Prompt Book that has text; the ones run last are listed first.
- **Blanks** (`{{who}}`, `{{tone:plain|formal}}`, `{{room=lab}}`) are asked for in one small form, which also says what
  goes to the model: the selected text, or else the whole note (the first 12,000 characters of a longer one, said before
  and after). Cancel or Escape sends nothing.
- **The answer is a proposal.** It appears beside the text when there is room, else under the note, whose pane gets shorter
  by exactly that much: it never lies over the text or the tools. It is shown formatted; a picture is written out with its
  address and links are not followed from it.
- **Buttons:** *Replace the selection* (only for a selection that is still as it was sent, and only when all of it was
  sent), *Insert below* (after the selected block, or at the end), *New note linked to this one*, *Copy*, *Try again*,
  *Discard*. Inserting and replacing are one step of Undo, with the text before kept in History.
- **A slow model:** the answer appears as it is written; *Stop* keeps what was written to read or copy. The note can be
  edited meanwhile. A passage that changed is never overwritten.
- **Model off, unreachable or not on this computer:** said in words; nothing is changed or lost.
- A proposal belongs to its note. It waits there while another note is open, and is gone when the page is reloaded or
  closed: it is held in memory only.
- **Keyboard:** after running, the cursor is back in the note; *Go to the proposal* in `Ctrl/⌘+K` (or Tab past the note)
  reaches it, Escape goes back.

## What is never sent or kept

- A locked note is refused, also while the lock is open.
- The note's text and the prompt are all that is sent. Embedded notes and boards are not read: only the link as written is
  there. A link that names something locked, and a locked title written out, are replaced by a mark before sending and put
  back into the answer (known limits: [threat model](../threat-model.md)). The vault is never read.
- If the lock closes while the model writes, or something is locked meanwhile, the answer is thrown away, also what was
  already shown of it. A finished proposal stays when the lock closes. It is thrown away when its note is locked, or a
  note its text linked to.
- If the note changed elsewhere and was read again meanwhile, Insert below goes below the passage when its text is
  still there exactly once, else to the end.
- Values typed in blanks are remembered on this computer. Those typed on a note that is then locked (a run on it, a
  template put into it or made into it) are forgotten.
- Prompt, blanks, note text and answer are not logged; the change record holds only that a proposal was made, by which
  model. Blank values are remembered in this browser as for *Fill in*, secret-named ones never.
- The note's text is data: it stands between fences it cannot close, and nothing in an answer is run or acted on.

## Templates that ask

- A template with blanks of its own (outside code; `{{date}}`, `{{time}}`, `{{weekday}}` and `{{title}}` are filled as
  before) asks for them in the same form: before a *new note from a template* is made, and before it is inserted into a
  note with `/template`. Cancel makes and inserts nothing. A blank left empty, with no default, stays as written.
- A meeting note made from a series' template does not ask: its blanks stay in the note.
