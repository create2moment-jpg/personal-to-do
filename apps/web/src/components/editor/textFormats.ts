import { type Editor, Extension } from "@tiptap/core";
import { closeHistory } from "@tiptap/pm/history";
import type { ResolvedPos } from "@tiptap/pm/model";
import { type EditorState, Plugin, TextSelection, type Transaction } from "@tiptap/pm/state";
import { toast } from "sonner";
import { MOD } from "../../lib/platform";
import { canAlign, COLOR_CSS, FONT_CSS, FORMAT_MARKS, type NoteAlign, SIZE_CSS } from "../../lib/noteFormats";
import { COLORS, FONTS, SIZES, TEXT_TOOLS, type TextTool } from "../../lib/textFormat";
import { isHighlighted, toggleHighlight } from "./highlight";

/** What the buttons, the keys and the / menu do to the selected text (how it is stored: lib/noteFormats). */

/** Font, size and colour: one of a list, or the normal one (null). */
export type ValueTool = "font" | "size" | "color";
export const VALUE_TOOLS: Record<ValueTool, { mark: string; normal: string; options: readonly { id: string; label: string }[] }> = {
  font: { mark: "noteFont", normal: FONTS[0].label, options: FONTS.filter((f) => FONT_CSS[f.id]) },
  size: { mark: "noteSize", normal: "Normal", options: SIZES.filter((x) => SIZE_CSS[x.id]) },
  color: { mark: "noteColor", normal: "Normal", options: COLORS.filter((c) => COLOR_CSS[c.id]) },
};
export const valueOf = (editor: Editor, tool: ValueTool): string | null => (editor.getAttributes(VALUE_TOOLS[tool].mark).value as string | undefined) ?? null;
export function setValue(editor: Editor, tool: ValueTool, id: string | null) {
  if (!editor.isEditable) return;
  const { mark } = VALUE_TOOLS[tool];
  if (id) editor.chain().focus().setMark(mark, { value: id }).run();
  else editor.chain().focus().unsetMark(mark).run();
}

export type AlignTool = "left" | NoteAlign;
export const ALIGN_TOOLS = ["left", "center", "right", "justify"] as const;

/** The cell a place is in, with its table and its column. */
function cellAt($pos: ResolvedPos) {
  for (let d = $pos.depth; d > 1; d--) if ($pos.node(d).type.spec.tableRole === "row") return { table: $pos.node(d - 1), start: $pos.start(d - 1), column: $pos.index(d) };
  return null;
}
export const inTable = (state: EditorState) => !!cellAt(state.selection.$from);

export function alignOf(state: EditorState): AlignTool {
  const { $from } = state.selection;
  const cell = cellAt($from);
  const value = cell ? cell.table.firstChild?.maybeChild(cell.column)?.attrs.align : $from.parent.attrs.textAlign;
  return (ALIGN_TOOLS as readonly unknown[]).includes(value) ? (value as AlignTool) : "left";
}
/** Align the paragraphs and headings of the selection; in a table, the columns (that is what Markdown can hold). */
export function align(state: EditorState, to: AlignTool): Transaction | null {
  const { tr } = state;
  const value = to === "left" ? null : to;
  const columns = new Map<number, { table: NonNullable<ReturnType<typeof cellAt>>["table"]; columns: Set<number> }>();
  state.selection.ranges.forEach(({ $from, $to }) =>
    state.doc.nodesBetween($from.pos, $to.pos, (n, pos) => {
      if (!n.isTextblock) return true;
      const cell = cellAt(state.doc.resolve(pos + 1));
      if (cell) {
        const known = columns.get(cell.start) ?? { table: cell.table, columns: new Set<number>() };
        columns.set(cell.start, known);
        known.columns.add(cell.column);
      } else if (canAlign(n) && n.attrs.textAlign !== value) tr.setNodeAttribute(pos, "textAlign", value);
      return false;
    }),
  );
  if (to !== "justify")
    for (const [start, { table, columns: wanted }] of columns)
      table.forEach((row, rowAt) => row.forEach((cell, cellPos, i) => void (wanted.has(i) && cell.attrs.align !== value && tr.setNodeAttribute(start + rowAt + 1 + cellPos, "align", value))));
  return tr.docChanged ? closeHistory(tr) : null;
}

const CLEARED = ["bold", "italic", "strike", "code", ...FORMAT_MARKS];
/** The selected text (or, with nothing selected, the paragraph the cursor is in) as plain text. Links, headings and lists stay. */
export function clearFormats(state: EditorState): Transaction | null {
  let { selection } = state;
  if (selection.empty) {
    const { $from } = selection;
    if (!$from.parent.isTextblock) return null;
    selection = TextSelection.create(state.doc, $from.start(), $from.end());
  }
  const all = state.apply(state.tr.setSelection(selection));
  const lit = isHighlighted(all) ? toggleHighlight(all) : null; // the `==` around it
  const now = lit ? all.apply(lit) : all;
  const { tr } = now;
  for (const { $from, $to } of now.selection.ranges) for (const m of CLEARED) if (state.schema.marks[m]) tr.removeMark($from.pos, $to.pos, state.schema.marks[m]);
  now.doc.nodesBetween(now.selection.from, now.selection.to, (n, pos) => void (n.attrs.textAlign && tr.setNodeAttribute(pos, "textAlign", null)));
  const out = state.tr;
  for (const t of [lit, tr]) t?.steps.forEach((step) => out.step(step));
  if (state.selection.empty) out.setStoredMarks([]);
  return out.docChanged || state.storedMarks?.length ? closeHistory(out) : null;
}

export const run = (editor: Editor, make: (s: EditorState) => Transaction | null) => {
  const tr = editor.isEditable && make(editor.state);
  if (tr) editor.view.dispatch(tr);
  editor.view.focus();
  return true;
};

/** The buttons, keys and / menu entries for the alignment. The first paragraph of a callout holds its name: nothing happens there, so it is said. */
export const alignText = (editor: Editor, to: AlignTool) => {
  if (editor.isEditable && to !== "left") {
    let names = 0;
    let others = 0;
    const { from, to: end } = editor.state.selection;
    editor.state.doc.nodesBetween(from, end, (n) => void (n.isTextblock && (canAlign(n) ? others++ : n.type.name === "paragraph" && names++)));
    if (names && !others) toast.message("The name of a callout cannot be aligned", { description: "The text under it can, after an empty line." });
  }
  return run(editor, (s) => align(s, to));
};

/** The names and keys of the shared list, with the keys that are free in a note: Ctrl+K is the command menu, Ctrl+S (also with Shift) saves a version. */
export const NOTE_TOOLS = {
  ...(TEXT_TOOLS as Record<keyof typeof TEXT_TOOLS, TextTool>),
  strike: { ...TEXT_TOOLS.strike, keys: `${MOD} Shift X` },
  link: { label: TEXT_TOOLS.link.label, icon: TEXT_TOOLS.link.icon } as TextTool,
  left: { ...TEXT_TOOLS.left, keys: `${MOD} Shift L` },
  center: { ...TEXT_TOOLS.center, keys: `${MOD} Shift E` },
  clear: { ...TEXT_TOOLS.clear, keys: `${MOD} \\` },
};

// Ctrl+Shift+R and Ctrl+Shift+J belong to the browser (load again, downloads or tools): right and justify have buttons only.
export const TextFormatKeys = Extension.create({
  name: "textFormatKeys",
  addKeyboardShortcuts() {
    const { editor } = this;
    return {
      "Mod-u": () => editor.commands.toggleMark("underline"),
      "Mod-Shift-x": () => editor.commands.toggleMark("strike"),
      "Mod-Shift-s": () => true, // saves a version (NotesView): no strikethrough as well
      "Mod-Shift-l": () => alignText(editor, "left"),
      "Mod-Shift-e": () => alignText(editor, "center"),
      "Mod-\\": () => run(editor, clearFormats),
    };
  },
  priority: 1200,
  // a link copied from Google Docs or Word says itself that it is underlined: that is how links look, not a format
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        transformPastedHTML: (html) => {
          if (!/<a[\s>]/i.test(html)) return html;
          const doc = new DOMParser().parseFromString(html, "text/html"); // a page of its own: nothing in it is loaded or run
          for (const el of doc.querySelectorAll<HTMLElement>("a, a *")) {
            if (/underline/.test(el.style?.cssText ?? "")) for (const p of ["text-decoration", "text-decoration-line"]) el.style.removeProperty(p);
            if (el.tagName === "U") el.replaceWith(...el.childNodes);
          }
          for (const u of doc.querySelectorAll("u")) if (u.children.length === 1 && u.firstElementChild!.tagName === "A" && u.textContent === u.firstElementChild!.textContent) u.replaceWith(u.firstElementChild!);
          return doc.body.innerHTML;
        },
      },
    }),
  ],
});
