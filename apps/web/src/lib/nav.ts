import {
  BarChart3,
  BookOpenText,
  Brain,
  CalendarDays,
  CalendarRange,
  Clock3,
  FileText,
  FolderKanban,
  Inbox,
  Library,
  type LucideIcon,
  NotebookPen,
  Rocket,
  Waypoints,
  Settings,
  Sparkles,
  SquareKanban,
  Sun,
  Target,
  TrendingUp,
  Workflow,
  Users,
  LayoutDashboard,
  SquarePen,
  KeyRound,
  CalendarClock,
  Grid3x3,
} from "lucide-react";
import type { ViewId } from "./ui-store";

export interface NavItem {
  id: ViewId;
  label: string;
  icon: LucideIcon;
  phase?: string; // set = not built yet
}

export const NAV_GROUPS: { label: string; items: NavItem[] }[] = [
  {
    label: "Plan",
    items: [
      { id: "today", label: "Today", icon: Sun },
      { id: "board", label: "Task board", icon: SquareKanban },
      { id: "week", label: "Week", icon: CalendarRange },
      { id: "roadmap", label: "Roadmap", icon: Waypoints },
      { id: "sprint", label: "Sprint", icon: Rocket },
      { id: "upcoming", label: "Upcoming", icon: CalendarDays },
      { id: "backlog", label: "Backlog", icon: Inbox },
      { id: "projects", label: "Projects", icon: FolderKanban },
      { id: "meetings", label: "Meetings & time", icon: Clock3 },
      { id: "people", label: "People", icon: Users },
      { id: "renewals", label: "Renewals", icon: CalendarClock },
    ],
  },
  {
    label: "Think",
    items: [
      { id: "notes", label: "Notes", icon: NotebookPen },
      { id: "book", label: "Prompt Book", icon: BookOpenText },
      { id: "knowledge", label: "Knowledge", icon: Library },
      { id: "ai", label: "Assistant", icon: Sparkles },
      { id: "boards", label: "Boards", icon: LayoutDashboard },
      { id: "mandala", label: "Mandala", icon: Grid3x3 },
      { id: "scratch", label: "Scratchpad", icon: SquarePen },
      { id: "workflows", label: "Workflows", icon: Workflow },
      { id: "vault", label: "Vault", icon: KeyRound },
    ],
  },
  {
    label: "Grow",
    items: [
      { id: "career", label: "Career", icon: TrendingUp },
      { id: "goals", label: "Goals", icon: Target },
      { id: "skills", label: "Skills", icon: Brain },
      { id: "reviews", label: "Reviews", icon: FileText },
      { id: "analytics", label: "Insights", icon: BarChart3 },
    ],
  },
];

export const SETTINGS_ITEM: NavItem = { id: "settings", label: "Settings", icon: Settings };

export const ALL_NAV: NavItem[] = [...NAV_GROUPS.flatMap((g) => g.items), SETTINGS_ITEM];

/** Second key of the "g <key>" navigation chords. */
export const GOTO_KEYS: Record<string, ViewId> = {
  t: "today",
  a: "board",
  w: "week",
  r: "sprint",
  h: "roadmap",
  m: "meetings",
  u: "upcoming",
  b: "backlog",
  p: "projects",
  n: "notes",
  k: "book",
  d: "knowledge",
  c: "career",
  g: "goals",
  l: "skills",
  v: "reviews",
  i: "analytics",
  j: "ai",
  f: "workflows",
  o: "boards",
  x: "scratch",
  e: "people",
  y: "vault",
  q: "renewals",
  z: "mandala",
  s: "settings",
};

