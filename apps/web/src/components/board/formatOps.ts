/** What the format buttons and keys do, to an open text box or to whole items (no React). */
import { type BoardItem, hasFormat, MAX_TEXT } from "../../lib/board";
import { hasLook, isList, type ListKind, type Look, LOOKS, setLook, setList, settle, type Sel } from "../../lib/boardFormat";
import type { OpenEditor } from "./activeEditor";

export type FormatOp = Look | ListKind;
const isLook = (op: FormatOp): op is Look => (LOOKS as readonly string[]).includes(op);
export const has = (op: FormatOp, s: Sel) => (isLook(op) ? hasLook(s, op) : isList(s, op));
/** The text with the format on or off. A text that would become too long to save stays as it is. */
export const fits = (next: Sel, s: Sel) => (next.text.length > MAX_TEXT && next.text.length > s.text.length ? s : next);
const apply = (op: FormatOp, s: Sel, on: boolean) => fits(isLook(op) ? setLook(s, op, on) : setList(s, on ? op : null), s);
export const whole = (i: BoardItem): Sel => ({ text: i.text, start: 0, end: i.text.length });

/** The change for whole items: on for all of them, or off when all have it. */
export function formatItems(op: FormatOp, items: BoardItem[]): (i: BoardItem) => Partial<BoardItem> {
  const about = items.filter((i) => hasFormat(i) && i.text.trim());
  const on = !about.every((i) => has(op, whole(i)));
  const ids = new Set(about.map((i) => i.id));
  return (i) => (ids.has(i.id) ? { text: apply(op, whole(i), on).text } : {});
}
/** The words lose bold, italic, underline and strikethrough; lists and links stay. */
export const clearLooks = (s: Sel) => setLook(s, LOOKS, false);

const MARKS: Record<Look, [string, string]> = { bold: ["**", "**"], italic: ["*", "*"], underline: ["<u>", "</u>"], strike: ["~~", "~~"] };
/** The word the caret is in, or the caret itself. */
export function atCaret(s: Sel): Sel {
  if (s.start !== s.end) return s;
  const before = /[^\s*~<>]*$/.exec(s.text.slice(Math.max(0, s.start - 200), s.start))![0].length;
  const after = /^[^\s*~<>]*/.exec(s.text.slice(s.end, s.end + 200))![0].length;
  return before && after ? { text: s.text, start: s.start - before, end: s.end + after } : s;
}
/** A format key or button in an open text box: for what is selected, for the word the caret is in, or for what is typed next. */
export function formatOpen(ed: OpenEditor, op: FormatOp) {
  const s = ed.read();
  if (!isLook(op)) return ed.write(apply(op, s, !has(op, s)));
  const w = atCaret(s);
  if (w.start !== w.end) {
    const next = apply(op, w, !has(op, w));
    // the caret stays in its word
    return ed.write(s.start === s.end ? { ...next, start: Math.min(next.end, next.start + s.start - w.start), end: Math.min(next.end, next.start + s.start - w.start) } : next);
  }
  const [a, b] = MARKS[op];
  const at = s.start;
  if (s.text.startsWith(b, at) && (op !== "italic" || s.text[at + 1] !== "*" || s.text[at + 2] === "*")) {
    // out of it again; a space that was just typed goes outside too
    const from = s.text.lastIndexOf("\n", at - 1) + 1;
    const stop = s.text.indexOf("\n", at);
    const line = s.text.slice(from, stop < 0 ? undefined : stop);
    return ed.write({ text: s.text.slice(0, from) + settle(line) + s.text.slice(from + line.length), start: at + b.length, end: at + b.length });
  }
  ed.pair(fits({ text: s.text.slice(0, at) + a + b + s.text.slice(at), start: at + a.length, end: at + a.length }, s), a.length, b.length);
}
