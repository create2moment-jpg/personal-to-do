import { comboLabel, comboOf, shortcutsOf } from "./layoutKeys";
import { activate, allLayouts, getLayoutStore, startEdit } from "./layoutStore";
import { ALL_NAV } from "./nav";

/**
 * Choose a layout and go to the page it remembers. What is being typed is not lost: leaving a field saves it as it always does
 * (the field is left first), and the cursor comes back when the field is still there.
 */
export function switchToLayout(id: string) {
  const field = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
  field?.blur();
  activate(id);
  const page = getLayoutStore().doc.quick?.[id]?.page;
  if (page && ALL_NAV.some((n) => n.id === page) && window.location.hash.split("/")[1] !== page) window.location.hash = `#/${page}`;
  else if (field?.isConnected) field.focus({ preventScroll: true });
}

/** The layout this key press is the shortcut of. */
export function layoutForPress(e: KeyboardEvent): string | undefined {
  const combo = comboOf(e);
  if (!combo) return undefined;
  const { doc } = getLayoutStore();
  for (const [id, key] of shortcutsOf(allLayouts(doc), doc.quick)) if (key === combo) return id;
  return undefined;
}

/**
 * Open Today and start editing a layout: the one in force, or the named one (which only becomes the active one when it is saved, so
 * Cancel leaves everything as it was). Today is the only page with a widget grid; the sidebar and right panel are edited there too.
 */
/** True while a widget, tab or gadget is being dragged: Esc then cancels the drag, not the whole edit. */
export const layoutDrag = { active: false };

export function beginLayoutEdit(id?: unknown) {
  if (window.location.hash !== "#/today") window.location.hash = "#/today";
  startEdit(typeof id === "string" ? id : undefined); // also used as a click handler, which passes its event
}

/** The layouts that have a shortcut, as rows of the shortcut help. */
export function layoutShortcutRows(apple = false): [string, string][] {
  const { doc } = getLayoutStore();
  const keys = shortcutsOf(allLayouts(doc), doc.quick);
  return allLayouts(doc).flatMap((l): [string, string][] => (keys.has(l.id) ? [[`Layout: ${l.name}`, comboLabel(keys.get(l.id)!, apple)]] : []));
}
