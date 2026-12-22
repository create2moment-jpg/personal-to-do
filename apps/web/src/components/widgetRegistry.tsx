import { CalendarClock, Clock3, Inbox, ListChecks, type LucideIcon, Sun, SquareKanban } from "lucide-react";
import type { ComponentType } from "react";
import { TODAY_WIDGETS, type WidgetSpec } from "../lib/layoutCatalog";
import { ActionsWidget, BoardWidget, HeroWidget, MeetingsWidget, TimelineWidget, TrayWidget } from "../views/today/widgets";

/**
 * The widget registry: every widget a page can place on its grid. Adding one later means one catalog entry
 * (lib/layoutCatalog.ts: id, title, sizes) and one line here (icon and component); it then appears in every layout on its own.
 */
export interface WidgetDef extends WidgetSpec {
  icon: LucideIcon;
  component: ComponentType;
}

const COMPONENTS: Record<string, { icon: LucideIcon; component: ComponentType }> = {
  hero: { icon: Sun, component: HeroWidget },
  meetings: { icon: CalendarClock, component: MeetingsWidget },
  timeline: { icon: Clock3, component: TimelineWidget },
  tray: { icon: Inbox, component: TrayWidget },
  board: { icon: SquareKanban, component: BoardWidget },
  actions: { icon: ListChecks, component: ActionsWidget },
};

export const WIDGETS: Record<string, Record<string, WidgetDef>> = {
  today: Object.fromEntries(TODAY_WIDGETS.map((s) => [s.id, { ...s, ...COMPONENTS[s.id]! }])),
};
