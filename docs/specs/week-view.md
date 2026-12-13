# Week view: the main view

Status: built (apps/web/src/views/WeekView.tsx, components/Week*.tsx, lib/weekModel.ts, lib/weekPrefs.ts, styles/week.css). This is the design spec adjusted to what was built; deviations are listed at the end.

Goal: the owner works from the Week view all day. It must show, at a glance and without scrolling much:
what is planned per day, what is **in progress**, what is **blocked**, what is **done**, and which topics are
**new** (not planned yet). Visual hierarchy over uniformity: active work is prominent, finished work is small.
No card should wrap to 3–4 lines because the columns are too narrow.

## 1. Page header (compact)
- One row: week title "Dec 7 – Dec 13" + prev/next/This week, sprint line, and on the right the view controls
  (Density: Comfortable / Compact; "Hide done"; "Weekend: auto / show / fold").
- **Status strip** directly under the title: clickable chips with counts for this week
  `● 4 New  ◐ 2 In progress  ⛔ 1 Blocked  ○ 11 Planned  ✓ 8 Done` (+ "3 overdue" in red when > 0).
  Clicking a chip **focuses** that state: matching cards stay full colour, others dim to ~35% opacity (not
  hidden: the shape of the week stays). Click again (or Esc) to clear. The focus is announced to screen readers.
- **Weekly objectives** become one horizontal row of compact pills (emoji + text + tick), max 3, with an
  "Edit" affordance that opens the existing inline editing. Saves ~120 px of height. Empty state: one
  "Set this week's objectives" link.

## 2. The grid: width goes where the work is
- Workdays (per the user's working-days setting, default Mon–Fri) share the width; **today's column is
  1.25× wider** and highlighted. **Weekend columns fold** to a narrow rail (~56 px) showing the day name,
  date and a count badge; they unfold automatically when they hold open tasks or meetings, and the user can
  toggle (setting: auto / show / fold). A folded day still accepts drops (it unfolds while dragging over it).
- **Past days** (before today) in the current week are slightly narrower (0.85×) and muted header; their
  unfinished tasks show an "overdue" tint.
- Minimum workday column width ~200 px; below that the grid scrolls horizontally inside its container
  (never the page) — at 1280–1600 px with folded weekends a workday column should be ≥ 210 px.
- Day header: weekday + date, capacity bar (planned vs capacity, already there), and a one-line summary
  "3h 10m / 6h 18m · 2 mtg". Meetings collapse to **one line** "3 meetings · 2h" that expands on click
  (the current per-meeting rows stay available when expanded; a meeting happening now is shown inline).

## 3. Cards: one idea per line, details inline
Order within a day: **In progress → Blocked → Planned → Done** (keep manual order within a group).

Active card (planned / in progress / blocked), Comfortable density:
- Line 1: status icon + **title** (14px, weight 500), clamped to **2 lines** with the full title in a tooltip
  and the accessible name.
- Line 2 (12px, muted, single line, truncates): priority as a small coloured marker (P1 red, P2 amber, P3 blue,
  P4 none), estimate "~45m" or "35m / 1h30", due chip only if due within 3 days or overdue, project shown as
  the card's **left edge colour** (3px) plus the project name in the meta line, tags collapsed to the first tag
  + "+2".
- Compact density: title on **1 line** (ellipsis) + meta icons only (no project name text), card padding
  reduced — a day should fit ~10–12 active cards at 1080p.

State styling (colour is never the only signal; each has an icon and an accessible "(in progress)" etc.):
- Planned: neutral card, hollow circle.
- **In progress**: accent-tinted background, half-filled circle icon, small "In progress" label.
- **Blocked**: orange left edge (overrides project edge) + "Blocked" label; dependency-blocked keeps its
  existing "waiting on …" hint.
- Overdue (scheduled before today, not done): subtle red tint + "overdue" in the meta line.
- **Done**: collapses to a **single small line** (12px, muted, check icon, title struck through, no meta),
  grouped at the bottom of the day under a "Done · 3" divider that can be collapsed (remembered). "Hide done"
  hides these groups entirely (and the Done chip still shows the count).
- Clicking the status icon cycles nothing destructive: the existing done toggle stays on the check icon; a
  small menu (or the existing sheet) changes Planned / In progress / Blocked. Add a keyboard path.

## 4. The side panel: "Topics" (replaces the current Backlog / Sprint panel, keeps all their functions)
A right-hand panel (same place as today's Backlog panel; same responsive behaviour: side panel ≥ 1600 px,
bottom bar 1280–1599 px as implemented in cycle 7) with a segmented control:
- **New** — backlog topics not planned yet, newest first, with a "created this week" dot; search box; this is
  today's Backlog list (drag onto a day to plan; the "Plan for…" select stays).
- **Sprint** — the sprint backlog (as today).
- **In progress** — everything in progress, including items not on a day this week (with their day).
- **Blocked** — everything blocked, with what blocks it.
- **Done** — finished this week, grouped by day, compact one-liners.
Counts on each segment. The selected segment is remembered (localStorage, try/catch).
Cards in the panel use the same card component and densities.

## 5. Behaviour that must not regress
Drag & drop (mouse, touch, keyboard) between days, from New/Sprint onto days, back to backlog; the
cycle-8 human drag announcements; roll-over button + server Undo; "Plan for…"; capacity numbers; the
Weekly review tab; week navigation and day-change following (dayClock); accessible region names for day
columns ("Monday 7 December"); the toaster offset `--week-bar` for the bottom bar; phone width (390 px):
days stack vertically, no horizontal page scroll, touch targets ≥ 24 px; light and all dark palettes,
contrast ≥ 4.5 for text (done lines included, they are muted but must still meet 4.5).

## 6. Added requirements (owner)

### A. Calendar entries from the Week view
- Each day header has a **+ Meeting** button (accessible name "Add a meeting on Tuesday 8 December"; icon only in narrow columns). It opens the
  existing meeting dialog prefilled with that day and the **next free half-hour in working hours** (after now for today, never inside a meeting).
- The dialog shows one-click repeat choices at once: Only this day, Every day, Every weekday, Every week on <weekday>, Every 2 weeks, Every month
  (the existing Once/Daily/Weekdays/Weekly/Monthly selector stays below them for the details: days, end date).
- A click on the empty part of a day's meetings line opens the same dialog. A new meeting shows at once (the week is refetched).
- Quick capture (`c`) already understands `meeting: Title @day @HH:MM ~20m weekly`, from the Week view too.

### B. Focus mode
- **Focus** toggle in the header, shortcut `\` (listed in `?`), Esc or the floating "Exit focus" button leaves it. It hides the sidebar, the gadget
  dock and the Topics panel; the app shell carries it as `data-focus="true"` on `.shell` (Week view only). Remembered in localStorage.
  Ctrl+K and the `g` shortcuts keep working. The Topics panel can also be collapsed on its own (>= 1600 px: a slim rail; the 1280-1599 px bar has Show/Hide).

### C. Screen sizes
- No width cap on the Week page. From 2200 CSS px: meetings open, the weekend unfolds in auto, cards show their whole meta and every tag, the Topics
  panel is wider (25rem). From 3000 CSS px the Topics segments are columns side by side (New | Sprint | In progress | Blocked | Done).
- Small screens: with the sidebar, workday columns are about 180-200 px at 1366-1440 px and the grid scrolls inside itself below the minimum; Focus mode gives
  workday columns of 200 px and more at 1280 px.

### D. Hide the weekend
- Weekend setting: auto / show / fold / **hide**. "Weekend" days are the days outside the working-days setting (default Sat/Sun). With hide, Mon-Fri share
  the width. If a hidden day holds open tasks or meetings the page shows a "Weekend: 2 tasks, 1 meeting · show" button that shows the days for now.
  Planned work stays where it is.

## 7. Deviations from the original design text
- Column minimums are 12rem (workday) and 9.5rem (past day or unfolded weekend day), about 170 px and 135 px at the default font size, not 200 px: with
  the sidebar open at 1440 px 200 px columns do not fit. Wider screens and Focus mode reach 200 px and more.
- An unfolded weekend day that is not today gets a smaller share (0.7x) so workdays keep the room.
- The "New" chip opens the Topics panel instead of focusing cards (new topics are not on the grid). Overdue is a state of the card (`data-overdue`), counted
  in its own red chip.
- A blocked dependency ("waiting on ...") stays a planned card with its Waiting hint; "Blocked" means status blocked.
- Quick-repeat labels say "Only this day" and "Every month" so they do not repeat the names of the existing selector.
- The status strip sits in the tab row (right side) instead of a row of its own.
- The Done segment lists tasks completed since the Monday of the week on screen (completed_since), grouped by the day they were completed.

## 8. Data the panel uses (no backend change)
`GET /api/tasks`: `status=backlog&order=newest` (New, with `q` for search), `status=in_progress`, `status=blocked`, `status=done&completed_since=<Monday>`;
`GET /api/tasks/{id}/dependencies` for "Waiting on ...". The sprint backlog still comes with `GET /api/weeks/{day}`.


## 9. Lanes layout, adjustable sizes (R-040)

- **Lanes** (default; the toolbar switch Lanes | Cards, kept in the Week preferences): rows In progress (Blocked work
  is shown here, with a "N blocked" note), Planned and Done (foldable) by day columns; every cell takes drops and scrolls on
  its own; the page itself does not scroll. A drop on a cell sets the day and the status (In progress, Planned, Done) and offers
  Undo. Keyboard: Space picks up, left/right move between days, up/down between rows, Space drops; announcements name day and row.
- **Day header:** weekday, date, capacity bar and "planned / capacity", meetings on one line, "+" (inline add) and "+ Meeting".
- **Tray** (replaces the Topics panel in Lanes): "Unscheduled N" plus the Topics segments as wrapping chips, searchable, chips drag onto
  cells; collapsible; height by handle or by keys; remembered.
- **Sizes, both layouts:** row heights (dividers), day widths (a handle on each border between days, a multiplier per weekday,
  min 96 px), the tray height and, in Cards, the grid height are drag-adjustable and stored in the Week preferences; double-click
  resets one, *Reset layout* in the Show menu resets all.
- **Cards** fill the window height from 1600 px wide; each day scrolls inside; the panel stays beside the grid.
- **Show menu:** Topics panel (or tray), each Topics segment (one always stays), and "Segments as columns" (Cards, 3000 px+; off by default).
- **Weekend:** a Mon–Fri / 7 days toggle at the left of the toolbar next to the Weekend select; hidden days are removed from the grid.
- **Display size Auto:** 14 px, 16 px at 2400 px, 18 px at 3200 px, 20 px at 3600 px.
- Deviations: no per-day notes strip (no data model for it); no separate right info panel in Lanes (the tray holds the unscheduled work and the
  status strip above holds the counts); Lanes falls back to Cards under 1100 px; blocked tasks share the In progress row.
- **Bullet points** (description lines `- `, `* `, `• `, `- [ ]`, `- [x]`): up to three on a card, checkboxes tick in place and save into the
  description with Undo, "+ point" / key `.` appends; setting `bullets` in the Week preferences, hidden in Compact. The Lanes tray chips do not show them.
- **Estimate − / +:** step 5/10/15/30 min (workspace setting `estimate_step_minutes`), debounced into one save and one Undo, optimistic capacity.
- **Default estimate** `default_estimate_minutes` (30): applied by the API's task create and by capture, never by the service layer (import, demo).
