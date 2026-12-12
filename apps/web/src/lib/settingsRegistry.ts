import { Bell, DatabaseBackup, Info, Keyboard, LayoutGrid, type LucideIcon, Palette, PanelLeft, CalendarRange, Clock3, Settings as Gear, ShieldCheck, Sparkles } from "lucide-react";
import { SHORTCUTS, shortcutRowId } from "./shortcuts";

/** Settings, as data: the categories (left list) and every row, with its words. Search and the jump-to-row links read this. */
export type CategoryId = "general" | "appearance" | "sidebar" | "week" | "work" | "notifications" | "gadgets" | "ai" | "privacy" | "backup" | "keyboard" | "about";

export interface Category {
  id: CategoryId;
  label: string;
  icon: LucideIcon;
  /** The tile colour (white glyph on it); chosen so the white glyph keeps 3:1. */
  tile: string;
  /** Device-local categories can be reset; server-backed ones keep their own buttons. */
  local: boolean;
}

export const CATEGORIES: Category[] = [
  { id: "general", label: "General", icon: Gear, tile: "#6b7280", local: true },
  { id: "appearance", label: "Appearance", icon: Palette, tile: "#2f6fe0", local: true },
  { id: "sidebar", label: "Sidebar & Layout", icon: PanelLeft, tile: "#0f87a8", local: true },
  { id: "week", label: "Week view", icon: CalendarRange, tile: "#d63a3a", local: true },
  { id: "work", label: "Work & Calendar", icon: Clock3, tile: "#c8661a", local: false },
  { id: "notifications", label: "Notifications", icon: Bell, tile: "#d6336c", local: false },
  { id: "gadgets", label: "Gadgets", icon: LayoutGrid, tile: "#7c4ddb", local: false },
  { id: "ai", label: "AI", icon: Sparkles, tile: "#5b4fd6", local: false },
  { id: "privacy", label: "Privacy & Lock", icon: ShieldCheck, tile: "#2a7f4f", local: false },
  { id: "backup", label: "Backup & Data", icon: DatabaseBackup, tile: "#4b5563", local: false },
  { id: "keyboard", label: "Keyboard", icon: Keyboard, tile: "#6b7280", local: false },
  { id: "about", label: "About", icon: Info, tile: "#3b6fb6", local: false },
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

  r("week", "week-density", "Density", "Comfortable or Compact cards in the Week view.", "cards compact comfortable"),
  r("week", "week-weekend", "Weekend", "Auto folds the weekend on screens narrower than 1600 px.", "saturday sunday fold hide show"),
  r("week", "week-hide-done", "Hide done", "Done tasks are not listed in the week’s days.", "completed finished hide"),
  r("week", "week-panel", "Topics panel", "Start with the Topics panel folded away.", "side panel collapse new sprint blocked"),
  r("week", "week-segment", "Default topic list", "Which Topics list shows first when there is room for one.", "segment new sprint in progress blocked done"),
  r("week", "week-focus", "Focus mode", "Hides the sidebar, the gadget dock and Topics for the widest week. Press \\ on the Week view to toggle.", "wide full width distraction"),

  r("work", "work-timezone", "Time zone", "Detected from this device on first run. Decides what “today” is and what time the timeline shows.", "timezone clock region"),
  r("work", "work-hours", "Working hours", "Used for capacity and the timeline.", "start end workday office"),
  r("work", "work-days", "Workdays", "Days without working hours have no capacity.", "weekdays monday friday week"),
  r("work", "work-buffer", "Focus buffer", "Kept free for interruptions, email and breaks.", "interruptions slack percent"),
  r("work", "work-default-task", "Tasks without an estimate count as", "Used for capacity until you set a task’s own time. 0 = don’t count them.", "estimate default duration minutes"),
  r("work", "work-sprint", "Sprint length", "Default for new sprints.", "iteration weeks"),

  r("notifications", "reminders", "Reminders", "Gentle reminders while the app is open: before meetings, when a timebox starts, and what is due today.", "notify desktop alerts meeting due timebox permission"),
  r("gadgets", "gadgets", "Gadgets", "Choose which gadgets the dock shows, and in what order.", "dock clock agenda calendar habits focus timer calls assistant"),
  r("ai", "ai", "Local AI", "A model that runs on this computer. Off unless you set it up.", "llm model ollama assistant offline copilot"),
  r("privacy", "lock", "Lock", "Protect notes and boards behind a password, and lock again after a while.", "password encrypt secure auto-lock"),
  r("privacy", "privacy-workspace", "Workspace", "Everything runs on this machine. No telemetry, no cloud calls, no account.", "private demo telemetry local offline"),
  r("backup", "backup", "Backup and restore", "Verified, checksummed archives. A restore moves your current data aside and saves a safety backup first.", "archive export restore safety encrypted keep"),
  r("backup", "import-data", "Move data in from other tools", "Todoist, Trello, Notion, Jira, Excel, Markdown and more, with the `ppos import` command.", "import migrate todoist trello notion jira csv markdown onenote evernote"),
  r("backup", "backup-cli", "Back up, restore, export (command line)", "The same archives the buttons make: ppos backup, ppos restore, ppos export.", "terminal cli command"),
  r("keyboard", "shortcuts", "Keyboard shortcuts", "Every action is reachable from the keyboard.", "dialog list help all shortcuts"),
  ...SHORTCUTS.map(([label, combo]) => r("keyboard", shortcutRowId(label), label, combo, `shortcut key keys ${combo}`)),
  r("about", "about-version", "Version", "The app and database versions.", "build schema release"),
  r("about", "about-data", "Data location", "Your data folder. It lives apart from the app, so upgrades never touch it.", "folder path directory where"),
  r("about", "about-docs", "Documentation", "Guides for backups, importing, and how the app is built.", "help docs guide readme"),
];

const ROW_BY_ID = new Map(ROWS.map((x) => [x.id, x]));
export const rowMeta = (id: string): RowMeta => ROW_BY_ID.get(id) ?? { id, cat: "general", label: id };
export const categoryOf = (id: CategoryId): Category => CATEGORIES.find((c) => c.id === id)!;

/** Old and friendly section names in addresses (#/settings/<section>): kept working. */
const ALIASES: Record<string, { cat: CategoryId; row?: string }> = {
  layout: { cat: "sidebar" },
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
  time: { cat: "work" },
  "local-ai": { cat: "ai" },
};

/** What an address section means: a category, optionally a row inside it. Unknown sections give nothing. */
export function resolveSection(section: string | undefined): { cat: CategoryId; row?: string } | null {
  if (!section) return null;
  const s = section.toLowerCase();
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
