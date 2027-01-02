import { CalendarDays, CalendarClock, Clock, Flame, ListTodo, Phone, Sparkles, Star, Timer, type LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { Layout } from "./layoutModel";
import { getEffectiveLayout, subscribeLayout, updateActive } from "./layoutStore";
import { loadPanelCollapsed, setPanelCollapsed, subscribePanel } from "./panelState";
import type { ViewId } from "./ui-store";

export type GadgetId = "clock" | "agenda" | "calendar" | "upnext" | "priorities" | "habits" | "calls" | "focus" | "assistant";

export const GADGETS: Record<GadgetId, { label: string; icon: LucideIcon; hint: string }> = {
  clock: { label: "Clock", icon: Clock, hint: "Time, date and how far through your working day you are" },
  agenda: { label: "Today's meetings", icon: CalendarClock, hint: "Next meeting with a countdown, and the rest of today" },
  calendar: { label: "Calendar", icon: CalendarDays, hint: "Month view with meetings, planned and due work per day" },
  upnext: { label: "Up next", icon: ListTodo, hint: "The task to pick up now" },
  priorities: { label: "Top priorities", icon: Star, hint: "Today's three starred tasks" },
  habits: { label: "Habits", icon: Flame, hint: "Small daily or weekly habits and their streaks (off until you turn it on)" },
  calls: { label: "Calls", icon: Phone, hint: "Call timer and your recent calls" },
  focus: { label: "Focus timer", icon: Timer, hint: "25 / 50 / 90 minute focus blocks" },
  assistant: { label: "Assistant", icon: Sparkles, hint: "Local AI status and a quick question box" },
};

export const DEFAULT_ORDER: GadgetId[] = ["clock", "agenda", "calendar", "upnext", "priorities", "habits", "calls", "focus", "assistant"];
/** Opt-in gadgets: hidden until turned on in Settings → Gadgets (also for existing setups). */
export const DEFAULT_HIDDEN: GadgetId[] = ["habits"];

/** Pages with wide content start with the dock collapsed to a slim strip, until it is folded or unfolded by hand. */
const WIDE_VIEWS: ViewId[] = ["notes", "week", "book", "knowledge", "career", "board", "goals", "skills", "reviews", "analytics", "ai", "workflows", "settings", "boards", "people", "scratch", "vault", "renewals", "mandala"];

export interface GadgetPrefs {
  order: GadgetId[];
  hidden: GadgetId[];
  /** Folded or not. "all" counts for every page once the fold button was used; the older choices per page count until then. Kept per device, not in the layout. */
  collapsed: Partial<Record<ViewId | "all", boolean>>;
}

export const GADGETS_KEY = "ppos.gadgets.v1"; // the old per-device key: left in place, no longer the source of truth

let view: { panel: object; device: object; value: GadgetPrefs } | null = null;

/** The dock's part of the active layout, as the dock and Settings read it, with where it is folded on this device. Ids from a newer version are ignored here and kept in the layout. */
function viewOf(l: Layout): GadgetPrefs {
  const device = loadPanelCollapsed();
  if (view?.panel !== l.rightPanel || view.device !== device) {
    const known = l.rightPanel.widgets.filter((g) => g.id in GADGETS);
    // what a layout says about folding is from before it became a choice of the device: it is the starting point
    const collapsed = { ...l.rightPanel.collapsed, ...device } as GadgetPrefs["collapsed"];
    view = { panel: l.rightPanel, device, value: { order: known.map((g) => g.id as GadgetId), hidden: known.filter((g) => g.hidden).map((g) => g.id as GadgetId), collapsed } };
  }
  return view.value;
}

export const loadGadgetPrefs = (): GadgetPrefs => viewOf(getEffectiveLayout());

const sameList = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((x, i) => x === b[i]);

export function saveGadgetPrefs(next: GadgetPrefs) {
  const cur = loadGadgetPrefs();
  const folded = Object.fromEntries(Object.entries(next.collapsed).filter(([k, v]) => typeof v === "boolean" && cur.collapsed[k as ViewId | "all"] !== v)) as Record<string, boolean>;
  if (Object.keys(folded).length) setPanelCollapsed(folded);
  if (sameList(next.order, cur.order) && sameList([...next.hidden].sort(), [...cur.hidden].sort())) return; // only folding changed: the layout stays as it is
  updateActive((l) => {
    const unknown = l.rightPanel.widgets.filter((g) => !(g.id in GADGETS));
    const was = new Map(l.rightPanel.widgets.map((g) => [g.id, g]));
    const widgets = [...next.order.filter((g) => g in GADGETS).map((g) => ({ ...was.get(g), id: g as string, hidden: next.hidden.includes(g) })), ...unknown];
    for (const g of DEFAULT_ORDER) if (!widgets.some((w) => w.id === g)) widgets.push({ id: g, hidden: DEFAULT_HIDDEN.includes(g) });
    return { ...l, rightPanel: { ...l.rightPanel, widgets } };
  });
}

const subscribe = (l: () => void) => {
  const off = [subscribeLayout(l), subscribePanel(l)];
  return () => off.forEach((f) => f());
};

/** The dock's preferences (part of the active layout, folding apart): shared by the dock and Settings. */
export function useGadgetPrefs() {
  const prefs = useSyncExternalStore(subscribe, loadGadgetPrefs, loadGadgetPrefs);
  const isCollapsed = (view: ViewId) => prefs.collapsed.all ?? prefs.collapsed[view] ?? WIDE_VIEWS.includes(view);
  return { prefs, save: saveGadgetPrefs, isCollapsed };
}
