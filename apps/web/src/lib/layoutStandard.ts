import { CATALOG } from "./layoutCatalog";
import { DEFAULT_WEEK, type Layout, normalizeLayout, type Placement, type StandardId } from "./layoutModel";

/** The three layouts that come with the app. They are code, read-only: changing one while it is active makes your own copy. */

const P = (id: string, x: number, y: number, w: number, h: number, hidden = false): Placement => ({ id, x, y, w, h, hidden, fit: true });

const BASE = {
  schema: 1,
  rev: 0,
  updatedAt: "",
  base: null,
  week: DEFAULT_WEEK,
};

const raw: Record<StandardId, unknown> = {
  balanced: {
    ...BASE,
    id: "balanced",
    name: "Balanced",
    sidebar: { mode: "always", order: [], hidden: [] },
    rightPanel: { mode: "shown", widgets: CATALOG.gadgets.map((g) => ({ id: g.id, hidden: g.off === true })), collapsed: {} },
    pages: {
      today: {
        widgets: [P("hero", 0, 0, 12, 12), P("meetings", 0, 12, 12, 6), P("timeline", 0, 18, 12, 10), P("tray", 0, 28, 3, 40), P("board", 3, 28, 9, 40), P("actions", 0, 68, 12, 5)],
      },
    },
  },
  focus: {
    ...BASE,
    id: "focus",
    name: "Focus",
    sidebar: { mode: "always", order: [], hidden: CATALOG.tabs.filter((t) => !["today", "board", "week", "backlog", "notes", "scratch", "goals"].includes(t)) },
    rightPanel: { mode: "hidden", widgets: CATALOG.gadgets.map((g) => ({ id: g.id, hidden: g.off === true })), collapsed: {} },
    pages: {
      today: {
        widgets: [
          P("hero", 2, 0, 8, 12),
          P("meetings", 2, 12, 8, 6),
          P("board", 2, 18, 8, 40),
          P("actions", 2, 58, 8, 5),
          P("timeline", 0, 63, 12, 10, true),
          P("tray", 0, 73, 3, 40, true),
        ],
      },
    },
  },
  wide: {
    ...BASE,
    id: "wide",
    name: "Wide",
    sidebar: { mode: "always", order: [], hidden: [] },
    rightPanel: { mode: "shown", widgets: CATALOG.gadgets.map((g) => ({ id: g.id, hidden: g.off === true })), collapsed: {} },
    pages: {
      today: {
        widgets: [P("hero", 0, 0, 12, 12), P("timeline", 0, 12, 12, 10), P("tray", 0, 22, 3, 40), P("board", 3, 22, 6, 40), P("meetings", 9, 22, 3, 6), P("actions", 9, 28, 3, 5)],
      },
    },
  },
};

export const STANDARD_LAYOUTS: Layout[] = (["balanced", "focus", "wide"] as StandardId[]).map((id) => normalizeLayout(raw[id])!);

export const standardLayout = (id: string): Layout | undefined => STANDARD_LAYOUTS.find((l) => l.id === id);
export const BALANCED: Layout = STANDARD_LAYOUTS[0]!;

export const STANDARD_BLURB: Record<StandardId, string> = {
  balanced: "Everything in its usual place. A good starting point.",
  focus: "A few tabs, no side panel and one calm column.",
  wide: "More side by side, made for screens 2400 px wide and up.",
};
