import type { EditorView } from "@tiptap/pm/view";

/**
 * Typing right after a click into a ProseMirror editor that did not have the focus.
 *
 * The browser puts the caret at the start of the text when the editor takes the focus, and ProseMirror only
 * corrects it when the clicked place differs from where its cursor already is (otherwise 20 ms later). Click where
 * the cursor already is (the end of a note just loaded or changed elsewhere) and type at once: the first keys land
 * at the start of the text. ``view.focus()`` sets the caret together with the focus, so there is no such gap.
 */
export function focusBeforeClick(view: EditorView, event: Event): false {
  const target = event.target as HTMLElement | null;
  // a field or button inside the text (a raw block's source, a checkbox) takes the click itself
  if ((event as MouseEvent).button === 0 && view.editable && !view.hasFocus() && !target?.closest?.('[contenteditable="false"], input, textarea, select, button')) view.focus();
  return false; // the click itself is ProseMirror's, as before
}
