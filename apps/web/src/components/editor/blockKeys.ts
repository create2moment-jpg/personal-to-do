import { Extension } from "@tiptap/core";
import { type Unit, move, unitOfSelection } from "./blockModel";
import { foldedSpans } from "./folding";
import { toggleHighlight } from "./highlight";

export interface BlockKeysStorage {
  /** Set by the handle and the text toolbar while they are on the page. */
  openMenu: ((unit: Unit) => void) | null;
  focusToolbar: (() => boolean) | null;
  moved: ((dir: -1 | 1, ok: boolean) => void) | null;
}

export const BlockKeys = Extension.create<Record<string, never>, BlockKeysStorage>({
  name: "blockKeys",
  addStorage() {
    return { openMenu: null, focusToolbar: null, moved: null };
  },
  addKeyboardShortcuts() {
    const go = (dir: -1 | 1) => () => {
      const { editor, storage } = this;
      if (!editor.isEditable) return false;
      const hidden = foldedSpans(editor.state); // a folded section goes along with its heading
      const unit = unitOfSelection(editor.state, hidden);
      const tr = unit && move(editor.state, unit, dir, hidden);
      if (tr) editor.view.dispatch(tr);
      storage.moved?.(dir, !!tr);
      return true; // also at the end of the road: the keys must not start selecting text there
    };
    return {
      "Alt-Shift-ArrowUp": go(-1),
      "Alt-Shift-ArrowDown": go(1),
      "Alt-Shift-m": () => {
        const unit = unitOfSelection(this.editor.state, foldedSpans(this.editor.state));
        if (!unit || !this.storage.openMenu) return false;
        this.storage.openMenu(unit);
        return true;
      },
      "Alt-F10": () => this.storage.focusToolbar?.() ?? false,
      "Mod-Shift-h": () => {
        const tr = this.editor.isEditable && toggleHighlight(this.editor.state);
        if (tr) this.editor.view.dispatch(tr);
        return !!tr;
      },
    };
  },
});
