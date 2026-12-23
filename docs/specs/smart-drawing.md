# Boards: smart drawing

Diagrams that look good enough to show to others, with help the owner confirms. Asked for on 2026-12-23:
arrows that fit the boxes, alignment that is suggested and confirmed ("not to make me crazy"), one switch that
turns it all off, and the local model on top.

## The rules for every step

- **One switch, "Smart drawing", off at first**: in the bar at the bottom right beside *Snap*, and in Settings → Boards.
  Off means off: no suggestion, no calculation, no button; the board is as it was before this feature.
- **Nothing moves by itself.** A suggestion shows a preview; only *Apply* changes the board, as one undo step.
  Tab applies too, but only where it would do nothing else: where it adds a mind-map child or moves to the next control it keeps
  doing that, and the chip names Tab only when it applies.
- **Quiet.** At most one suggestion at a time, small, beside the items it is about, never over them. It comes about a second after
  the last change, never while typing, dragging, drawing, presenting or on a read-only board. Esc or simply going on removes it.
  A suggestion that was turned down does not come back for the same items in the same places. After three in a row turned down
  it stays quiet for this board until it is opened again.
- Pinned items never move, and nothing is suggested that would need it. A group moves as a whole. Text is never changed.
- It works without any model. No new dependency. A board with 500 items stays as quick as before.
- The calculations are pure functions in `lib/` with their own tests; screens only draw them.

## Step 1: arrows that fit, and suggestions

- **Fit the arrow.** For an arrow between two items: the sides that face each other, a straight line when they are in line, else an
  elbow; around other items when there is a simple way (at most three bends); several arrows on one side are spread evenly; the label
  stands free of boxes and of other labels. Kept in the arrow's `style`; an arrow without it is drawn as today. When an item is moved, a fitted
  arrow follows and fits again: that is part of the arrow, not a suggestion. An arrow the owner shaped by hand is left alone.
- With Smart drawing on, **new** arrows are fitted from the start. For existing ones: *Fit arrows* on the selection (preview, Apply).
- **Suggestions** for the items just moved, added or resized and their neighbours: nearly in a row or column (within 24 px) → align;
  nearly equal gaps → make them equal; nearly the same size → same size. One chip in plain words, for example "Line up these 4", with *Apply* and *No*.
- **Tidy drawing** in the selection toolbar: all of it at once for the selection (align, gaps, sizes, arrows), as a preview first.

## Step 2: words to a diagram, without a model

- **Draw** (in the top bar while Smart drawing is on, and `draw` in the command menu) opens a side panel like *Ideas*. The text on the left,
  the preview on the canvas as a ghost, *Place* adds it as one group and one undo step in a free place of the view.
- The text: `Order -> Check -> Ship`, `Check -> Tell customer: no`, `Check?` for a decision; an indented list for a tree; and the plain part of
  Mermaid flowcharts (`A[Start] --> B{OK?}`, `B -->|yes| C`, `TD` and `LR`). A line that is not understood is named and marked; the rest still draws.
  At most 60 boxes.
- Our own layout in layers: few crossings, equal sizes per layer, equal gaps, arrows of step 1. Items are normal board items.
- The text stays with the group (`style`, no migration), so *Edit drawing* opens it again. Boxes are matched by name: what was moved by hand stays,
  new boxes stand beside their neighbour, removed ones are marked in the preview. A box the owner has written in keeps its words.
- On a locked board the text is protected like all other text of the board.

A new box whose words say "database" (or "db") or "cloud" gets that shape; a shape the text form has no word for is kept when the
text is applied again.

## Step 3: the local model

- A line above the text: "Say what to draw". The model answers only with the text of step 2, never with places; the same reader checks it, with
  one retry that names the error. The person sees text and preview and can change both before *Place*.
- "Add a check before shipping" sends the present text and the wish; the preview shows what is new and what goes.
- "Suggest a better layout or missing steps" gives at most three proposals to choose from.
- Never for a locked board. Without a model the line is not shown; all of steps 1 and 2 stays.
- Built like `application/brainstorm.py`, with a template of its own; nothing is stored before *Place*.

## Step 4: presenting to others

Frames are slides already. Chosen by the owner on 2026-12-23: step by step and the pointer first. Both belong to presenting, not to
the switch "Smart drawing": they are there without it, and a slide without steps is shown as today.

- **Step by step.** A slide can show its items one after another. In the frame's toolbar: *Steps* → *Show one by one*, which proposes an order
  (reading order, along the arrows where there are some; an arrow comes with the item it leads to; a group comes as one). Small numbers at the items while
  *Steps* is open; click items in the order wanted to change it, *Together with the one before* joins two, *Always there* takes an item out. Kept in the items'
  `style`, no migration; copying a frame copies its steps; new items are always there until they get a step.
- While presenting: → / Space / click shows the next step, then the next slide; ← goes one back; Shift with → or ← goes a whole slide; Home and End.
  Going back to a slide shows it complete. A calm fade, none with reduced motion. The counter shows slide and step. Items that have not come yet are not in the page at all,
  so nothing gives them away. Exports show every slide complete.
- **Pointer.** Hold or toggle with `P` while presenting (and a button in the bar): a soft bright dot that follows the mouse with a short fading trail; well visible on
  light and dark; the mouse arrow is hidden meanwhile. Holding the button draws a line that fades after about two seconds and is never saved. The bar and
  the mouse arrow go away after a few seconds without movement.
- Later, if wanted: speaker notes with a clock in a second window; a clean look for a slide as a preview; PDF and pictures with the same look.
