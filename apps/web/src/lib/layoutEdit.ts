import { startEdit } from "./layoutStore";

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
