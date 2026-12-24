# Design system

The visual and interaction language for Personal OS. Source of truth:
`apps/web/src/styles.css` (tokens + primitives) and `apps/web/src/components/`.

## Principles

- **Calm density.** Information-rich screens without noise: neutral surfaces,
  hairline borders (`--border`), one accent colour, colour reserved for meaning
  (priority, status, warnings).
- **Content first.** Chrome recedes; titles use tight tracking and weight, metadata
  is small and muted.
- **Motion with purpose.** Motion explains change (a card moving, a sheet
  arriving), never decorates. 120–200 ms, ease-out; springs for panels. Reduced
  motion is respected globally (`MotionConfig reducedMotion="user"`).
- **Light and dark are equals.** Every token has both values; screenshots of
  new work are checked in both.

## Tokens

| Group | Tokens |
|---|---|
| Surfaces | `--bg`, `--bg-sunken`, `--surface`, `--surface-2`, `--surface-hover` |
| Text | `--text`, `--text-2` (secondary), `--text-3` (muted) |
| Lines & depth | `--border`, `--border-strong`, `--shadow-sm`, `--shadow`, `--shadow-lg` |
| Accent | `--accent`, `--accent-2` (hover), `--accent-soft` (tints), `--accent-text` |
| Semantic | `--red`, `--orange`, `--yellow`, `--green`, `--blue`, `--purple` |
| Priority | `--p1` red · `--p2` orange · `--p3` blue · `--p4` muted |
| Radius | `--radius-xs` 5 · `--radius-sm` 7 · `--radius` 10 · `--radius-lg` 14 · `--radius-xl` 18 |
| Rhythm | `--row` (nav/list row height), `--space` (density multiplier) |

Dark palettes (`data-dark`): `graphite` (default), `obsidian` (true black for
OLED), `midnight` (navy), `forest` (green-tinted), `aubergine` (plum). Each
redefines surfaces, borders and text tint only; semantic colours and the accent
are shared, so any accent works on any palette.

Theme, accent (`indigo`, `violet`, `blue`, `teal`, `amber`, `rose`) and density
(`comfortable`, `compact`) are attributes on `<html>`: `data-theme`,
`data-accent`, `data-density`. They are UI preferences stored in the browser
only (never personal content).

## Settings screens

Settings uses grouped inset lists (`components/settings/controls.tsx`, `styles/settings.css`): a rounded
container with hairline separators, each row a label (+ help text) and a control on the right. Rows are
declared once in `lib/settingsRegistry.ts` (label, help, search keywords), which also feeds the search and the
jump-to-row links, so a new setting is one registry entry plus one `<Row id="…">`. Use a switch only for on/off,
a segmented control for 2–5 choices, a popup menu for longer lists. Tokens are the existing colour variables, so
every theme works; new accent colours go in `styles.css` as `--accent: #rrggbb` so `scripts/check_contrast.py` covers them.

## Charts

Rules follow the data-viz method (validated with its palette script against
the light surface and all five dark palettes):

- Categorical slots: `--series-1` blue (focus / remaining work) and
  `--series-2` orange (meetings) — light `#2a78d6` / `#eb6834`, dark `#3987e5`
  / `#d95926`. Charts never use the user's accent colour, so data colours stay
  stable when the accent changes.
- 2 px lines, 4 px rounded bar ends, 2 px surface gaps between stacked
  segments, dashed neutral line for reference values (ideal burndown).
- A legend whenever a chart has two or more series; single-series ranked bars
  are labelled directly and have no legend.
- Hover tooltips on every chart; text uses text tokens, never series colours.
- Charts render at their real pixel width (ResizeObserver) so labels stay 11 px.

## Typography

Inter Variable, bundled locally via `@fontsource-variable` (no font CDN — the
app works fully offline). Body 14 px / 1.45, slight negative tracking.
Page titles 26–30 px, weight 650–680, tracking −0.03 em. Numbers that change use
tabular figures (`.tnum`).

## Status & priority language

| Status | Mark |
|---|---|
| Planned | hollow ring, muted |
| In progress | half-filled ring, accent |
| Blocked / waiting | hollow ring, orange |
| Done | filled dot, green; title struck through and muted |

Priority shows as a flag (P1–P3) and colours the task checkbox ring. P4 shows
nothing — absence of priority is the default, not a label.

## Components

`Dialog` (centred, blurred backdrop), `Sheet` (right slide-over), `Kbd`/`Keys`,
`StatusDot`, `EmptyState` (icon + title + one helpful sentence), `ProgressRing`,
`TaskCard` / `SortableTaskCard`, segmented control, chips, filter chips.

- **Fill-in form** (`BlankForm`): one field per blank, a monospace preview of exactly what will be copied, Enter copies. Hidden values show as dots, also in the preview. Warnings sit under the preview, never block the button.

### Suggestions on the board

A suggestion changes nothing by itself. It shows the result as a preview (dashed accent outlines and arrows, what it would
replace faded) and one pill-shaped chip beside the items: the words, a primary **Apply** and a quiet **No** (Esc).
A key hint is shown only while the key really does that: Tab never changes its meaning.
At most one at a time, never while the person is typing, dragging or presenting, and it can be switched off entirely.

### Context menu on the board

Right-click, the menu key, or *More actions* in the selection toolbar open the same menu (`.menu-pop.b-menu`): short verbs, the
keys on the right (hidden on touch), arrows move through it, Esc closes. A text box keeps the browser's own menu.

- **PowerPoint export** always has the light look: the board's fills, ink `#1d1d22`, the slide title 24 pt bold at the top left, no shadows.

## Interaction rules

- Every action is keyboard reachable; shortcuts are shown where the action lives.
- Prefer **undo** over confirmation. Confirmation only for destructive,
  non-undoable actions (until soft delete lands).
- Updates are optimistic; errors roll back and explain themselves in a toast.
- Several messages lie in a stack. A tap, a click or the small "n more" pill opens them as a list that scrolls; Escape or "Show
  fewer" closes it. The closing cross is 24 px (44 px to touch). The bottom bar and the Week page's bar stay free.
- Empty states teach the next action (e.g. "Capture something with C").
- Unbuilt features are clearly labelled "Soon" with an honest preview — no dead
  buttons.

## Boards: previews of a drawing

A preview on the canvas is dashed in the accent colour and cannot be touched; what would be removed is dashed red with a cross.
Nothing is added or changed before the button in the side panel (*Place*, *Update*), which is one undo step. The panel is the
*Ideas* sheet: at the right, at the bottom on a phone. A line that is not understood is marked orange in the text and named below it.
Drawn boxes are blue, decisions yellow, round ends green.
With a local model a line *Say what to draw* stands above the text; what the model writes goes into the text, never onto the board.

## Boards: making things from something else

"Turn into…" and the mind map of a note share one dialog shape (`.bo-turn`): choices on top, the preview in a scrolling
box (`.bo-list`), one line on what does not happen, the lock question (`.bo-locked`), then Cancel and one button that
says what it makes. A search inside such a dialog lists its results under the field (`.bo-found`).

## Boards: the home

A grid of cards, each a 16:10 picture of the board (`BoardSketch`, colours through CSS), its name and one quiet line. The star and the
"…" menu lie on the picture and show on hover, on focus and always on touch screens; a set star stays visible. Templates are a row
of small cards that scrolls sideways. A locked board's picture is a lock. Locking a board that has readable copies or templates
asks first ("What was made from it stays readable:") with each name as a button that opens it; without any it locks at once.

## Boards: the bars

**Shapes and icons.** One button: the Shape tool, and under it, while it is in use, the choice of the shape (and "Icon…").
A selected shape keeps rectangle, ellipse and diamond as buttons; the others are one menu, "More shapes". The outline of the newer
shapes is one geometry (`lib/boardShapes`) for the canvas, the exports and where arrows dock. An icon's colours are the arrow colours
and the ink: they are readable in both themes.

**Drawing in a note.** "/" → Drawing opens the board over the whole page, with the same tools and no second frame around it; the back
arrow reads "Back to the note". Beside the board's name, quietly: the note it was drawn in and its home.

**Free up space.** Plain lines of sizes, one button to look, a grid of small previews with nothing ticked, and a red button that is off
until something is ticked; the question after it says "for good" and that older backups still have the files. The line
above the grid says that only files found unused by two looks at least a day apart are listed, and how many more can be removed from tomorrow.

**Mark up.** A selected picture has "Mark up": a dialog with one row of tools, the picture, and one plain sentence on what saving does.
After saving, the same dialog says that the original is still stored and offers to remove it (a red button, asked once). One strong red
for marks, solid black for black-out.

**Pens.** One button: the pen tool; while it is in the hand, a small panel beside the tools holds three widths, the marker, the eraser
and five colours. The usual ink is drawn light on the dark board (strokes made with these pens). Drawing over a slide has the same
choices in a bar at the bottom left, which fades with the other presenting controls.

The top bar holds what is about the whole board: find, show it, help with it (Draw, Ideas, Comments), protect it, take it
out, and More. What adds to the board lives in the tool bar, under Insert. A new entry goes into More or Insert first; the
bar gets a button only for something used all the time. Labels (`.lbl`) give way by the board's width, entries never.
Menus of the bars use `BarMenu` (keyboard, on screen at every width), and each entry is also offered to Ctrl+K
(`lib/boardCommands.ts`).

## Notes: tables

A table is as wide as its text, never wider than the note; a wide one scrolls inside itself. Its handles are quiet and appear only
at the table in use: one grip on the top border for the column, one on the left border for the row, a low "+" beside and under the
table. Their menus are the block menu's (`.nb-menu`), with the same names as in Ctrl+K. A cell holds text: nothing that Markdown
could not write is offered or accepted in it, and what is pasted is made plain and the person is told.

## Notes: find and replace

A slim bar under the note's toolbar, at the right, over the text: it takes no room and the note does not jump. The replace line is
folded away until asked for. All hits are marked softly (yellow), the current one strongly with an outline, so it does not rest on
colour alone. Escape closes it and leaves the cursor at the hit.

## Checklist for new UI

- [ ] Works in light and dark, all six accents, both densities.
- [ ] Keyboard path exists and is discoverable.
- [ ] Loading, empty and error states designed.
- [ ] No horizontal scroll at 390 px width.
- [ ] Covered by a Playwright test of the main interaction.

## Presenting a board

- Zoom into one item glides 0.38 s (board and slide frame together; none with reduced motion). The small slides are light like
  the exports and turned down a little in the dark.
- The presenter window: this slide large on the left, what comes next smaller above the notes, the time so far big, the clock quiet.
  Notes are 1.35rem and scroll. Two buttons, Back and Next. Messages to the speaker are a small pill above the bar (toasts are
  not shown on a slide).
- All slides (G) covers the screen with the slides in their order; the current one has a soft accent rim, skipped ones are faded.
- The slide list is a side panel like Ideas and Draw: one row per slide (number, small picture, name, an eye to skip it). The
  picture is the drag handle; a skipped slide is faded and has "–" for a number.
- Nothing of the editor on a slide: no dots, toolbars, pins, comments or toasts. What has not come yet is not in the page.
- A step fades in over 0.28 s, only when going forwards; not with reduced motion. Going back is instant.
- While an order is set, small accent numbers sit on the items' corners (constant screen size), "–" with a dashed ring for "always
  there", and one toolbar like the selection toolbar.
- The pointer is red with a white rim (seen on light, dark and red items), grows with screens taller than 1080 px, and has a 0.18 s
  trail (none with reduced motion). The bar and the mouse arrow go away after 3 s of rest; the bar stays for keyboard focus.

## Showing a board to others

The share view is one board and its bar: the title (read only), Find, Present, Draw, Blur cards, Full screen, and a quiet Close
or "End share view". Nothing is added to it without a row in the table of [specs/share-view.md](specs/share-view.md): it is a
list of what is let in.

## Quick capture: a line for a note

Where it goes is one sentence of bold parts with chevrons (note › heading › first/last) above the line itself, shown with an
accent bar as it will be written. Choices (heading list, *First | Last*) sit under it; a note or heading to be made is a button,
never made by Enter alone.

## Ask and prepare

One box to ask in on the Assistant page, with *Search* beside *Ask* (which turns into *Stop* while the model looks things up). Under it
one row of chips: the three jobs (only while Ask and prepare can be used) and *Plan my day*; then the example questions while nothing
else is shown. Lookups are quiet lines ("looked in: overdue tasks, 12 found"). Proposed steps are boxes with a tick at the left and a
remove cross; above the week's steps a small table gives the load per day, now and with the ticked steps, a too full day in the danger
colour. Nothing is filled in or done before *Do the ticked ones*; *Undo* stays beside the result. Switched off, the same box asks the
single question as before.
