import { startEdit } from "./layoutStore";

/** Open Today and start editing the layout in force. The only page with a widget grid; the sidebar and right panel are edited there too. */
export function beginLayoutEdit() {
  if (window.location.hash !== "#/today") window.location.hash = "#/today";
  startEdit();
}
