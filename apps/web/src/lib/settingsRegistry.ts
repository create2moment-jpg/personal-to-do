import { Bell, LayoutDashboard, DatabaseBackup, Info, Keyboard, LayoutGrid, ListChecks, type LucideIcon, NotebookPen, Palette, PanelLeft, RefreshCw, CalendarRange, Clock3, Settings as Gear, ShieldCheck, SquareKanban, Sparkles, Sun } from "lucide-react";
import { SHORTCUTS, shortcutRowId } from "./shortcuts";

/** Settings, as data: the categories (left list) and every row, with its words. Search and the jump-to-row links read this. */
export type CategoryId = "general" | "appearance" | "sidebar" | "layouts" | "today" | "week" | "tasks" | "notes" | "boards" | "work" | "notifications" | "gadgets" | "ai" | "privacy" | "backup" | "keyboard" | "updates" | "about";

/** The left list is grouped under small headings, like System Settings. */
export const GROUPS = ["Personal", "Views", "Work", "System"] as const;
export type GroupName = (typeof GROUPS)[number];
/** "changed" is a screen of its own (every setting that differs from its default), not a category with rows. */
export type SectionId = CategoryId | "changed";

export interface Category {
  id: CategoryId;
  label: string;
  group: GroupName;
  /** One line under the title. */
  blurb: string;
  icon: LucideIcon;
  /** The tile colour (white glyph on it); chosen so the white glyph keeps 3:1. */
  tile: string;
  /** Device-local categories can be reset; server-backed ones keep their own buttons. */
  local: boolean;
}

export const CATEGORIES: Category[] = [
  { id: "general", label: "General", group: "Personal", blurb: "Start-up and moving your preferences between devices.", icon: Gear, tile: "#6b7280", local: true },
  { id: "appearance", label: "Appearance", group: "Personal", blurb: "Colour, text, shape and motion. Changes apply as you make them and are kept in this browser only.", icon: Palette, tile: "#2f6fe0", local: true },
  { id: "sidebar", label: "Sidebar & Panels", group: "Personal", blurb: "Where the navigation lives, what it lists, and the gadget dock.", icon: PanelLeft, tile: "#0f87a8", local: true },
  { id: "layouts", label: "Layouts", group: "Personal", blurb: "Which tabs and widgets show, where they sit and how big they are. Pick a standard layout or make your own.", icon: LayoutDashboard, tile: "#0b7a5e", local: false },
  { id: "today", label: "Today", group: "Views", blurb: "What the Today view shows.", icon: Sun, tile: "#e08a00", local: true },
  { id: "week", label: "Week view", group: "Views", blurb: "Lanes or Cards, the weekend, the tray of unscheduled work. The same options are in the view itself.", icon: CalendarRange, tile: "#d63a3a", local: true },
  { id: "tasks", label: "Tasks", group: "Views", blurb: "Defaults for new tasks and the quick-add language.", icon: ListChecks, tile: "#1f9d6b", local: false },
  { id: "notes", label: "Notes & Prompt book", group: "Views", blurb: "Editor panes and the book spread, remembered per browser.", icon: NotebookPen, tile: "#b5651d", local: true },
  { id: "boards", label: "Boards", group: "Views", blurb: "How the board canvas starts.", icon: SquareKanban, tile: "#7a5af0", local: true },
  { id: "work", label: "Work & Calendar", group: "Work", blurb: "Time zone, working hours and capacity. Saved to your workspace.", icon: Clock3, tile: "#c8661a", local: false },
  { id: "notifications", label: "Notifications", group: "Work", blurb: "What you are reminded of, and where.", icon: Bell, tile: "#d6336c", local: false },
  { id: "gadgets", label: "Gadgets", group: "Work", blurb: "The dock on the right of every page.", icon: LayoutGrid, tile: "#7c4ddb", local: false },
  { id: "ai", label: "AI", group: "Work", blurb: "A model that runs on this computer, if you want one.", icon: Sparkles, tile: "#5b4fd6", local: false },
  { id: "privacy", label: "Privacy & Lock", group: "System", blurb: "Everything stays on this machine. Lock notes and boards if you share it.", icon: ShieldCheck, tile: "#2a7f4f", local: false },
  { id: "backup", label: "Backup & Data", group: "System", blurb: "Archives, restores and moving data in from other tools.", icon: DatabaseBackup, tile: "#4b5563", local: false },
  { id: "keyboard", label: "Shortcuts", group: "System", blurb: "Every action is reachable from the keyboard.", icon: Keyboard, tile: "#6b7280", local: false },
  { id: "updates", label: "Updates", group: "System", blurb: "The version you run, and new ones when you ask.", icon: RefreshCw, tile: "#1f7a8c", local: false },
  { id: "about", label: "About", group: "System", blurb: "Version, data location and documentation.", icon: Info, tile: "#3b6fb6", local: false },
];

export interface RowMeta {
  id: string;
  cat: CategoryId;
  label: string;
  help?: string;
  keywords?: string;
}

const r = (cat: CategoryId, id: string, label: string, help?: string, keywords?: string): RowMeta => ({ id, cat, label, help, keywords });

export const ROWS: RowMeta[] = [
  r("general", "start-view", "Open at launch", "The view that opens when you start the app without a link. Links, bookmarks and the back button still go where they point.", "start startup home landing first page default view week today"),
  r("general", "language", "Language", "The interface is in English. Other languages are not available yet.", "locale translation english"),
  r("general", "settings-io", "Export or import settings", "Save this device’s preferences to a file, or load them from another device. Your tasks and notes are not part of it (see Backup & Data).", "transfer copy move json file sync devices restore preferences"),

  r("appearance", "theme", "Theme", "Follow the system or pick one.", "mode dark light system night day"),
  r("appearance", "palette", "Palette", "Light palettes are used in light mode, dark ones in dark mode; a seasonal theme follows your Light / Dark / System choice. Picking a palette switches to its mode. Seasonal themes bring their own accent colour.", "colours colors theme paper mist sage classic graphite obsidian midnight forest aubergine harbor ember seasonal winter christmas"),
  r("appearance", "accent", "Accent colour", "Buttons, links and highlights.", "color highlight custom picker indigo violet ocean teal amber rose green pink orange graphite"),
  r("appearance", "hemisphere", "Hemisphere", "Decides which season it is for the seasonal themes.", "season north south"),
  r("appearance", "decor", "Decoration level", "Seasonal decorations: snow, petals, leaves, lights. Always off when your system asks for reduced motion.", "snow lights christmas winter effects particles"),
  r("appearance", "snow-front", "Snow in front of content", "At Full, winter snow falls over the page as small, faint flakes (never over menus, dialogs or toasts).", "snow falling overlay"),
  r("appearance", "burst", "Seasonal celebration", "A burst of snowflakes from the checkbox when you complete a task, in the festive theme.", "snowflakes checkbox complete"),
  r("appearance", "display", "Display size", "Auto grows text on large, high-resolution monitors (24″–32″). Browser zoom still works.", "size scale text 4k monitor large small compact xl"),
  r("appearance", "zoom", "App zoom", "Scales text and layout; remembered on this device only.", "magnify scale percent bigger smaller"),
  r("appearance", "font-size", "Base font size", "Overrides the size set by Display size. Everything scales with it.", "text type size px bigger smaller"),
  r("appearance", "font", "Font", "The typeface of the whole app.", "typeface inter serif mono system san francisco"),
  r("appearance", "radius", "Corner roundness", "How round cards, buttons and fields are.", "corners radius sharp round rounded square"),
  r("appearance", "density", "Density", "Compact fits more on screen.", "spacing rows tight compact comfortable"),
  r("appearance", "motion", "Motion", "System follows your operating system’s reduced-motion setting.", "animation reduce transitions accessibility"),
  r("appearance", "translucent", "Translucency", "Blur behind dialogs, the hover sidebar and sticky headers. Turn off for crisper edges or a slower machine.", "blur vibrancy glass transparency"),
  r("appearance", "celebrations", "Celebrations", "A short confetti moment for big wins (top 3 done, sprint completed, week reviewed).", "confetti party fun"),

  r("sidebar", "sidebar-mode", "Sidebar", "Always shown, hidden until you move the mouse to the left edge, or a narrow rail of icons.", "navigation left menu hover hide auto-hide collapse icons rail overlay"),
  r("sidebar", "sidebar-width", "Sidebar width", "How wide the sidebar is when it shows its labels.", "narrow wide size"),
  r("sidebar", "dock-mode", "Right dock", "The gadget column on the right: always shown, only on hover, or hidden.", "gadgets panel right hover hide"),
  r("sidebar", "nav-counts", "Count badges", "The numbers next to Today and Backlog.", "badge number counter"),
  r("sidebar", "nav-items", "Navigation items", "Show, hide and reorder what the sidebar lists. Hidden items stay reachable from the command menu and the G shortcuts.", "reorder order hide show menu items views move drag"),

  r("layouts", "layouts-list", "Layouts", "Balanced, Focus and Wide come with the app and stay as they are: changing one makes your own copy. Edit, duplicate, rename, share or delete your own.", "layout editor edit widgets grid arrange tabs sidebar panel balanced focus wide standard custom duplicate rename delete export import"),
  r("layouts", "layouts-sizes", "Layout for each screen size", "Use a different layout on a large monitor than on a laptop or a smaller screen. This device only.", "monitor screen size 4k 24 32 inch resolution different per display"),
  r("layouts", "layouts-new", "New layout", "Start from any layout and give it a name.", "create add copy from"),
  r("today", "today-getting-started", "Getting started card", "Show the first-steps card on Today while the workspace has no tasks. Dismissing it on Today hides it for good; turn this on to bring it back.", "welcome first steps onboarding dismiss empty"),

  r("week", "week-layout", "Layout", "Lanes: status rows by day, filling the screen. Cards: one column of cards per day.", "lanes cards grid status rows columns"),
  r("week", "week-rows", "Row heights", "The share of the height each status row gets in Lanes. Drag the dividers in the view; reset them here.", "lanes divider resize height in progress planned done fold"),
  r("week", "week-tray", "Tray of unscheduled work", "Under the Lanes grid: open or collapsed, and how tall. Drag its top edge in the view.", "topics backlog chips unscheduled resize height collapse"),
  r("week", "week-density", "Density", "Comfortable or Compact cards in the Week view.", "cards compact comfortable"),
  r("week", "week-weekend", "Weekend", "Auto folds the weekend on screens narrower than 1600 px.", "saturday sunday fold hide show"),
  r("week", "week-bullets", "Bullet points on cards", "Shows the bullet points of a task’s description under its title (up to three), with checkboxes you can tick. Compact density hides them.", "bullets checklist description notes points checkbox"),
  r("week", "week-hide-done", "Hide done", "Done tasks are not listed in the week’s days.", "completed finished hide"),
  r("week", "week-panel", "Topics panel", "Start with the Topics panel folded away.", "side panel collapse new sprint blocked"),
  r("week", "week-segment", "Default topic list", "Which Topics list shows first when there is room for one.", "segment new sprint in progress blocked done"),
  r("week", "week-focus", "Focus mode", "Hides the sidebar, the gadget dock and Topics for the widest week. Press \\ on the Week view to toggle.", "wide full width distraction"),

  r("tasks", "tasks-default-time", "Time counted for a task without an estimate", "What a task without an estimate counts as in capacity until you set its own time. 0 = don’t count it. Saved to your workspace.", "estimate default duration minutes new task"),
  r("tasks", "tasks-default-estimate", "Default estimate for new tasks", "A task you add in the app (quick add, Week, Today, Backlog) starts with this estimate unless you give one (~45m). None leaves it empty. Imports are not changed.", "estimate default 30 minutes new task time"),
  r("tasks", "tasks-estimate-step", "Estimate step (− / +)", "How much each click of − or + on a card changes its estimate.", "estimate plus minus step increase decrease"),
  r("tasks", "tasks-give-estimate", "Give the default to open tasks", "One-off: every open task that has no estimate gets the default estimate. Undo is offered.", "estimate bulk apply existing unestimated"),
  r("tasks", "tasks-quick-add", "Quick-add language", "The same words work in quick capture and in every Add row.", "syntax tag priority estimate schedule due repeat project capture # ! ~ @ +"),
  r("notes", "notes-beside", "Second pane", "The note kept in the Open beside pane of Notes. Ctrl/Cmd-click a note to open it beside.", "split beside pane remembered note"),
  r("notes", "picture-text", "Words in pictures", "Search finds words in pictures of notes and boards. Read on this computer only.", "ocr tesseract screenshot search image text"),
  r("notes", "speaking", "Speaking instead of typing", "A microphone button in notes, the Scratchpad and quick capture. The words are made on your own computer.", "voice dictate speech microphone whisper audio"),
  r("notes", "speaking-setup", "Voice engine", "Turns what you say into words on this computer.", "voice speech set up install download fetch model parakeet"),
  r("notes", "speaking-after", "After speaking", "Insert the words at once, or show them to be checked first.", "voice dictate check review insert proposal"),
  r("notes", "speaking-button", "Microphone button", "The microphone in the gadget dock and the phone's bar.", "voice mic hide dock"),
  r("notes", "speaking-engine", "Engine used", "The built-in engine, or your own whisper.cpp.", "voice speech engine parakeet whisper"),
  r("notes", "speaking-words", "My words", "Names and terms to prefer, one a line.", "voice speech vocabulary dictionary names terms lidar hotwords"),
  r("notes", "speaking-language", "Spoken language", "German, English, or recognised from what you say.", "voice speech german english deutsch"),
  r("notes", "speaking-test", "Test the engine", "Runs the speech engine once to see that it works.", "voice speech whisper test"),
  r("notes", "book-spread", "Prompt book spread", "Two pages side by side in the Prompt Book on screens 1900 px wide or more.", "pages two page spread book wide"),
  r("boards", "board-minimap", "Minimap", "The small overview in the corner of a board canvas.", "map overview canvas corner navigator"),
  r("boards", "board-share", "Share view", "One board in its own window, to show to other people, with nothing else of the app. It protects against looking only: share that window, not the whole screen.", "present screen sharing video call privacy draw window"),
  r("boards", "board-smart", "Smart drawing", "Arrows that fit the boxes, and quiet suggestions to line things up. Nothing moves until you apply it. Off: the board works as without it.", "diagram arrows fit align suggestion tidy intelligent drawing"),

  r("work", "work-timezone", "Time zone", "Detected from this device on first run. Decides what “today” is and what time the timeline shows.", "timezone clock region"),
  r("work", "work-hours", "Working hours", "Used for capacity and the timeline.", "start end workday office"),
  r("work", "work-days", "Workdays", "Days without working hours have no capacity.", "weekdays monday friday week"),
  r("work", "work-buffer", "Focus buffer", "Kept free for interruptions, email and breaks.", "interruptions slack percent"),
  r("work", "work-default-task", "Tasks without an estimate count as", "Used for capacity until you set a task’s own time. 0 = don’t count them.", "estimate default duration minutes"),
  r("work", "work-sprint", "Sprint length", "Default for new sprints.", "iteration weeks"),

  r("notifications", "reminders", "Reminders", "Gentle reminders, in the app and on the desktop: before meetings, when a timebox starts, what is due today, and renewals.", "notify notification ubuntu closed renewal subscription password expiry desktop alerts meeting due timebox permission"),
  r("gadgets", "gadgets", "Gadgets", "Choose which gadgets the dock shows, and in what order.", "dock clock agenda calendar habits focus timer calls assistant"),
  r("ai", "ai", "Local AI", "A model that runs on this computer. Off unless you set it up.", "llm model ollama assistant offline copilot"),
  r("ai", "ask-ai", "Ask and prepare", "The local model looks things up itself and prepares steps to approve.", "ask assistant agent plan week meeting tasks from notes"),
  r("privacy", "lock", "Lock", "Protect notes and boards behind a password, and lock again after a while.", "password encrypt secure auto-lock"),
  r("privacy", "privacy-workspace", "Workspace", "Everything runs on this machine. No telemetry, no cloud calls, no account.", "private demo telemetry local offline"),
  r("backup", "backup", "Backup and restore", "Verified, checksummed archives. A restore moves your current data aside and saves a safety backup first.", "archive export restore safety encrypted keep"),
  r("backup", "backup-copy", "Copies in a second place", "One encrypted copy a day on a USB disk, a network share or in a synced folder, with a reminder when it is overdue.", "automatic encrypted onedrive office 365 microsoft off-site second usb disk external cloud nas sync passphrase reminder overdue"),
  r("backup", "free-space", "Free up space", "Where the space goes, and removing pictures and files that nothing uses. Nothing is removed by itself.", "storage size disk large unused orphan pictures files delete clean"),
  r("backup", "board-versions", "Earlier versions of boards", "How much they hold, and removing old ones without a name. Nothing is removed by itself.", "history free space size remove old versions board"),
  r("backup", "export-all", "Export everything", "A zip with your notes, boards, tasks, weeks and more, readable without the app.", "download zip markdown pdf csv excel take out leave everything offline"),
  r("backup", "export-locked", "Include locked notes and boards", "In the zip anyone can read them.", "lock private export zip"),
  r("backup", "import-data", "Move data in from other tools", "Todoist, Trello, Notion, Jira, Excel, Markdown and more, with the `ppos import` command.", "import migrate todoist trello notion jira csv markdown onenote evernote"),
  r("backup", "backup-cli", "Back up, restore, export (command line)", "The same archives the buttons make: ppos backup, ppos restore, ppos export.", "terminal cli command"),
  r("keyboard", "shortcuts", "Keyboard shortcuts", "Every action is reachable from the keyboard.", "dialog list help all shortcuts"),
  ...SHORTCUTS.map(([label, combo]) => r("keyboard", shortcutRowId(label), label, combo, `shortcut key keys keyboard ${combo}`)),
  r("about", "about-version", "Version", "The app and database versions.", "build schema release"),
  r("updates", "about-update", "Software update", "Get new versions from here.", "check for updates upgrade new version newest latest release refresh pull install"),
  r("about", "about-data", "Data location", "Your data folder. It lives apart from the app; an update backs it up first.", "folder path directory where"),
  r("about", "about-docs", "Documentation", "Guides for backups, importing, and how the app is built.", "help docs guide readme"),
];

const ROW_BY_ID = new Map(ROWS.map((x) => [x.id, x]));
export const rowMeta = (id: string): RowMeta => ROW_BY_ID.get(id) ?? { id, cat: "general", label: id };
export const categoryOf = (id: CategoryId): Category => CATEGORIES.find((c) => c.id === id)!;

/** Old and friendly section names in addresses (#/settings/<section>): kept working. */
const ALIASES: Record<string, { cat: SectionId; row?: string }> = {
  layout: { cat: "layouts" },
  layouts: { cat: "layouts" },
  navigation: { cat: "sidebar" },
  reminders: { cat: "notifications", row: "reminders" },
  lock: { cat: "privacy", row: "lock" },
  theme: { cat: "appearance", row: "palette" },
  themes: { cat: "appearance", row: "palette" },
  zoom: { cat: "appearance", row: "zoom" },
  data: { cat: "backup" },
  backups: { cat: "backup" },
  shortcuts: { cat: "keyboard" },
  calendar: { cat: "work" },
  meetings: { cat: "work" },
  boardmap: { cat: "boards", row: "board-minimap" },
  topics: { cat: "week", row: "week-tray" },
  lanes: { cat: "week", row: "week-layout" },
  time: { cat: "work" },
  "local-ai": { cat: "ai" },
};

/** What an address section means: a category, optionally a row inside it. Unknown sections give nothing. */
export function resolveSection(section: string | undefined): { cat: SectionId; row?: string } | null {
  if (!section) return null;
  const s = section.toLowerCase();
  if (s === "changed") return { cat: "changed" };
  const cat = CATEGORIES.find((c) => c.id === s);
  if (cat) return { cat: cat.id };
  if (ALIASES[s]) return ALIASES[s]!;
  const row = ROW_BY_ID.get(s);
  return row ? { cat: row.cat, row: row.id } : null;
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[̀-ͯ]/g, "");

export interface SearchHit {
  row: RowMeta;
  score: number;
}

/** Rows whose label, help or keywords contain every word typed (any order), best matches first. An empty query matches nothing. */
export function searchRows(query: string, rows: RowMeta[] = ROWS): SearchHit[] {
  const words = norm(query).split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const hits: SearchHit[] = [];
  for (const row of rows) {
    const label = norm(row.label);
    const help = norm(row.help ?? "");
    const kw = norm(row.keywords ?? "");
    const cat = norm(categoryOf(row.cat).label);
    let score = 0;
    let ok = true;
    for (const w of words) {
      if (label === w) score += 9;
      else if (label.startsWith(w) || label.includes(` ${w}`)) score += 6;
      else if (label.includes(w)) score += 4;
      else if (kw.includes(w)) score += 3;
      else if (help.includes(w)) score += 2;
      else if (cat.includes(w)) score += 1;
      else {
        ok = false;
        break;
      }
    }
    if (ok) hits.push({ row, score });
  }
  return hits.sort((a, b) => b.score - a.score);
}

/** Search hits grouped by category, in the order of the category list. */
export function groupHits(hits: SearchHit[]): { category: Category; hits: SearchHit[] }[] {
  return CATEGORIES.map((category) => ({ category, hits: hits.filter((h) => h.row.cat === category.id) })).filter((g) => g.hits.length > 0);
}
