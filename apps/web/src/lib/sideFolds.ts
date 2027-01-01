import { toggleSidebarPinned } from "./sidebarState";
import { loadAppearance, setAppearance } from "./theme";

/** Folds or unfolds the left side: full names and icons only. With "Show on hover" it pins or unpins instead. */
export function toggleLeftSide() {
  const now = loadAppearance();
  if (now.sidebar === "hover") toggleSidebarPinned();
  else setAppearance({ ...now, sidebar: now.sidebar === "icons" ? "always" : "icons" });
}

/** The right side knows itself what folding means (remembered per page; a drawer on a laptop), so it is only told. */
export const FOLD_RIGHT = "ppos:fold-right";
export function toggleRightSide() {
  if (loadAppearance().dock !== "hidden") window.dispatchEvent(new Event(FOLD_RIGHT)); // hidden in Settings: there is nothing to fold
}
