# Properties of notes, and a table of notes (B-068)

Asked for by the owner on 2026-12-30: for example every note of GT › V5 release with its status, owner and date in one table.

## What it is

- **Property:** a named field with a type: *choice* (named options with a colour), *person*, *date*, *text* (one line), *number*,
  *yes/no*. Definitions belong to the whole workspace, so "Status" means the same everywhere.
- **Value:** what one note has for one property. Empty is no value.
- **Table:** the notes of a place (a folder with its sub-folders, a project, a saved view, all notes), one row per note, with
  the title, the chosen properties and "changed". Each place remembers its own columns, order, sorting, grouping and filter.

## Rules

1. Nothing is made unasked. The first use offers *Status* (Not started, In progress, Done), *Owner* and *Due* as one press;
   they are ordinary properties, free to rename or remove.
2. Under the title of a note: the values it has, and the empty properties that are columns of its place (the nearest folder
   upwards that has a table). **Add property** picks one or makes one. No property and no table: only a quiet button.
3. A value is saved at once, by its own request, never with the text. It does not raise the note's `rev`, make a version or
   change `updated_at`. The request carries the value it replaces; when that is no longer true, nothing is written and the
   present value is shown (409). "The value it replaces" is the one that was there when the editor was opened.
   A typed number is taken only when it can be read one way ("1,000" is not guessed); a text that was not saved is
   offered again when the editor is opened.
4. Every change can be undone from its message. Removing a property says in how many notes it has a value, asks, and Undo
   brings definition and values back. An option in use is removed only after choosing what takes its place (or none).
   The type can change only between text and choice; others while no note has a value.
5. **Locked notes:** the values are encrypted with the note and are readable only while the lock is open. Locking leaves no
   plain value in the database, its log or the history. In the table a sealed note shows its title and a lock, and sorts and
   groups as "Locked"; filters on a property never tell anything about it. Removing the lock brings the values back.
   A property that has values in sealed notes can be removed only while the lock is open. Nothing, Undo included,
   writes a plain value for a locked note (the database refuses it).
   A choice that a person made, renamed or recoloured is shared vocabulary and stays. A choice that was only made from
   a text goes out of its property at the next lock when no open, untrashed note has it; its name and colour are kept
   encrypted with the locked note (and with a note in the trash), shown for that note, and put back with it. Undo of a
   value sends the choice's name and colour, so that it is made again if a lock has taken it out meanwhile.
6. The trash carries the values with the note. A property removed meanwhile is made again only if a value needs it.
   The note always comes back; a value of a property this database does not know (after a downgrade) is left out.
7. Not given to the local model, the assistant or the search in this version. A page of a review or dialogue follows the
   rules it has: its values are left out wherever its text is.
8. **Obsidian export:** values as front matter under the property's name, with the right YAML type. The note's own front
   matter wins: a key that is there already is not written twice. **Import:** a key whose name and value fit a property that
   exists becomes its value; every other key stays in the text as before, as do comment lines under a key that became a
   value, and everything from a quoted or bracketed value that is not closed on its own lines. An empty value is filled from a
   file that is taken; a value the note has is replaced only when "overwrite" was chosen, however new the file is. The
   preview and the result of the import have a line for every value that differs: the note, the property, the value kept
   and the one in the file, or with "overwrite" the old and the new one. Nothing is said of a locked note's values.
   Values do not make a note another note: importing the same vault again makes no
   second copy. Export then import into the same data changes nothing.
   Backup, restore, *Export everything* (a column per property) and the copy between computers carry it all.
9. Merging, moving or deleting folders never touches values. A folder's table settings go when the folder goes, and come back with Undo.

## Table

- **List | Table** above the notes; remembered per place. The table uses the whole width beside the places.
- Click a title to open the note; **Back to the table** returns to the same row. A click on a value edits it there; Tab, Enter,
  arrows and Escape work as in a spreadsheet. Last row: **New note** in this place, with the group's value when grouped.
- Columns: add, hide, order by drag or menu, width. Sort by any column; group by a choice, person or yes/no; filter by value,
  "empty", and dates (overdue, this week, before, after). A bar says which filter is on and how many notes it hides.
- 2,000 notes stay smooth: rows outside the window are not drawn. On a phone the table scrolls sideways, the title stays.

## Storage

Migration 0056, reversible: `note_properties` (id, name unique without case, type, options JSON, position, times),
`note_property_values` (note, property, value; both keys cascade), `note_property_seals` (note, encrypted JSON of all its
values), `note_tables` (place, settings JSON). Down refuses nothing, but the backup before a migration is the way back.

## Not now

A board by status (columns as in a kanban), a table inside a note (B-133), formulas, relations between notes, bulk edit.
