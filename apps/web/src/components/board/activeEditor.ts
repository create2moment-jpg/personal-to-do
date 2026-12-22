/** The text box of a board item that is open now, for the format toolbar above it. */
import { useSyncExternalStore } from "react";
import type { Sel } from "../../lib/boardFormat";

export interface OpenEditor {
  read: () => Sel;
  /** Put this text and selection in, as one step of the box's own undo. */
  write: (next: Sel) => void;
  /** The same for marks with nothing between them yet: they go again when nothing is typed there. */
  pair: (next: Sel, before: number, after: number) => void;
  focus: () => void;
  /** Save and close, as if the box had lost the focus. */
  close: () => void;
}
let open: OpenEditor | null = null;
let version = 0;
const listeners = new Set<() => void>();
export const activeEditor = () => open;
/** What is selected, or its look, changed: the buttons are drawn again. */
export function editorChanged() {
  version++;
  for (const l of listeners) l();
}
export function setActiveEditor(e: OpenEditor | null) {
  open = e;
  editorChanged();
}
const subscribe = (l: () => void) => {
  listeners.add(l);
  return () => void listeners.delete(l);
};
/** Is a text box open that can show formatting? */
export const useEditorOpen = () => useSyncExternalStore(subscribe, () => !!open);
export const useEditorVersion = () => useSyncExternalStore(subscribe, () => version);
/** The focus went into the toolbar of the open text box: the box stays open. */
export const inTextBar = (to: EventTarget | null) => to instanceof HTMLElement && !!to.closest(".b-text-bar");
