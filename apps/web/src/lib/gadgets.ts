import { CalendarDays, CalendarClock, Clock, Flame, ListTodo, Phone, Sparkles, Star, Timer, type LucideIcon } from "lucide-react";
import { useSyncExternalStore } from "react";
import type { Layout } from "./layoutModel";
import { getEffectiveLayout, subscribeLayout, updateActive } from "./layoutStore";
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

/** Pages with wide content start with the dock collapsed to a slim strip. */
const WIDE_VIEWS: ViewId[] = ["notes", "week", "book", "knowledge", "career", "board", "goals", "skills", "reviews", "analytics", "ai", "workflows", "settings", "boards", "people", "scratch"];

export interface GadgetPrefs {
  order: GadgetId[];
  hidden: GadgetId[];
  collapsed: Partial<Record<ViewId, boolean>>; // per page; missing = default for that page
}

export const GADGETS_KEY = "ppos.gadgets.v1"; // the old per-device key: left in place, no longer the source of truth

const views = new WeakMap<object, GadgetPrefs>();

/** The dock's part of the active layout, as the dock and Settings read it. Ids from a newer version are ignored here and kept in the layout. */
function viewOf(l: Layout): GadgetPrefs {
  let v = views.get(l.rightPanel);
  if (!v) {
    const known = l.rightPanel.widgets.filter((g) => g.id in GADGETS);
    v = { order: known.map((g) => g.id as GadgetId), hidden: known.filter((g) => g.hidden).map((g) => g.id as GadgetId), collapsed: l.rightPanel.collapsed as GadgetPrefs["collapsed"] };
    views.set(l.rightPanel, v);
  }
  return v;
}

export const loadGadgetPrefs = (): GadgetPrefs => viewOf(getEffectiveLayout());

export function saveGadgetPrefs(next: GadgetPrefs) {
  updateActive((l) => {
    const unknown = l.rightPanel.widgets.filter((g) => !(g.id in GADGETS));
    const widgets = [...next.order.filter((g) => g in GADGETS).map((g) => ({ id: g as string, hidden: next.hidden.includes(g) })), ...unknown];
    for (const g of DEFAULT_ORDER) if (!widgets.some((w) => w.id === g)) widgets.push({ id: g, hidden: DEFAULT_HIDDEN.includes(g) });
    return { ...l, rightPanel: { ...l.rightPanel, widgets, collapsed: { ...next.collapsed } as Record<string, boolean> } };
  });
}

/** The dock's preferences (part of the active layout): shared by the dock and Settings. */
export function useGadgetPrefs() {
  const prefs = useSyncExternalStore(subscribeLayout, loadGadgetPrefs, loadGadgetPrefs);
  const isCollapsed = (view: ViewId) => prefs.collapsed[view] ?? WIDE_VIEWS.includes(view);
  return { prefs, save: saveGadgetPrefs, isCollapsed };
}
