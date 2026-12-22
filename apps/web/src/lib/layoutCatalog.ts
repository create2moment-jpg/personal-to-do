import { NAV_GROUPS } from "./nav";

/**
 * What a layout can hold: the sidebar tabs, the right-panel gadgets and the widgets of each page that has a grid.
 * Plain data (no React), so the pure layout model and its tests can use it. The widget registry (components, icons)
 * is in components/widgets.tsx and must list the same ids.
 */
export interface WidgetSpec {
  id: string;
  title: string;
  hint: string;
  /** Smallest size, in grid columns (of 12) and row steps. */
  minW: number;
  minH: number;
  /** Size when it is added from the tray. */
  defW: number;
  defH: number;
  /** New widgets start fitted to their content (the height follows what is inside). */
  defFit: boolean;
}

export interface Catalog {
  /** Every sidebar tab id, in the default order (groups keep their place). */
  tabs: string[];
  /** Tabs that can never be hidden, so nobody is locked out. */
  pinnedTabs: string[];
  /** Right-panel gadget ids in the default order; `off` ones start hidden. */
  gadgets: { id: string; off?: boolean }[];
  pages: Record<string, WidgetSpec[]>;
}

export const TODAY_WIDGETS: WidgetSpec[] = [
  { id: "hero", title: "Day header", hint: "Greeting, date, objective, planned focus and progress", minW: 4, minH: 8, defW: 12, defH: 12, defFit: true },
  { id: "meetings", title: "Meetings", hint: "Today's meetings, call logging and scheduling", minW: 3, minH: 8, defW: 12, defH: 8, defFit: true },
  { id: "timeline", title: "Day timeline", hint: "The working day as a strip, for timeboxing", minW: 4, minH: 8, defW: 12, defH: 10, defFit: true },
  { id: "tray", title: "Backlog tray", hint: "Overdue, due and backlog work to drag into the day", minW: 3, minH: 14, defW: 3, defH: 40, defFit: true },
  { id: "board", title: "Day board", hint: "Planned, in progress, blocked and done", minW: 4, minH: 16, defW: 9, defH: 40, defFit: true },
  { id: "actions", title: "Day actions", hint: "Journal, end-of-day review and rolling work over", minW: 3, minH: 4, defW: 12, defH: 5, defFit: true },
];

export const GADGET_IDS = ["clock", "agenda", "calendar", "upnext", "priorities", "habits", "calls", "focus", "assistant"] as const;

export const CATALOG: Catalog = {
  tabs: NAV_GROUPS.flatMap((g) => g.items.map((i) => i.id as string)),
  pinnedTabs: ["today", "settings"],
  gadgets: GADGET_IDS.map((id) => ({ id, off: id === "habits" })),
  pages: { today: TODAY_WIDGETS },
};

/** The page that has a widget grid today (edit mode opens on it). */
export const GRID_PAGES = Object.keys(CATALOG.pages);
