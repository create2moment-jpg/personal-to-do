import { AlignCenter, AlignLeft, AlignRight, Bold, List, ListChecks } from "lucide-react";
import { alignNow, type BoardItem, defaultAlign, hasFormat, MAX_TEXT } from "../../lib/board";
import { isBold, isList, nextPoint, type Sel, setBold, setList } from "../../lib/boardFormat";
import { MOD } from "../../lib/platform";

export type FormatOp = "bold" | "bullet" | "check";
const has = (op: FormatOp, s: Sel) => (op === "bold" ? isBold(s) : isList(s, op));
/** The text with the format on or off. A text that would become too long to save stays as it is. */
function apply(op: FormatOp, s: Sel, on: boolean): Sel {
  const next = op === "bold" ? setBold(s, on) : setList(s, on ? op : null);
  return next.text.length > MAX_TEXT && next.text.length > s.text.length ? s : next;
}
const whole = (i: BoardItem): Sel => ({ text: i.text, start: 0, end: i.text.length });
/** The change for whole items: on for all of them, or off when all have it. */
export function formatItems(op: FormatOp, items: BoardItem[]): (i: BoardItem) => Partial<BoardItem> {
  const about = items.filter((i) => hasFormat(i) && i.text.trim());
  const on = !about.every((i) => has(op, whole(i)));
  const ids = new Set(about.map((i) => i.id));
  return (i) => (ids.has(i.id) ? { text: apply(op, whole(i), on).text } : {});
}

/** Put `next` into the text box as if it was typed, so that the browser's own undo knows it. */
function type(el: HTMLTextAreaElement, next: Sel) {
  const old = el.value;
  if (next.text !== old) {
    let a = 0;
    while (a < old.length && a < next.text.length && old[a] === next.text[a]) a++;
    let z = 0;
    while (z < old.length - a && z < next.text.length - a && old[old.length - 1 - z] === next.text[next.text.length - 1 - z]) z++;
    el.setSelectionRange(a, old.length - z);
    const put = next.text.slice(a, next.text.length - z);
    if (!(put ? document.execCommand("insertText", false, put) : document.execCommand("delete")) || el.value !== next.text) {
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, "value")!.set!.call(el, next.text);
      el.dispatchEvent(new Event("input", { bubbles: true }));
    }
  }
  el.setSelectionRange(next.start, next.end);
}
const selOf = (el: HTMLTextAreaElement): Sel => ({ text: el.value, start: el.selectionStart, end: el.selectionEnd });
/** A format key or button while the text is being edited: for what is selected, or the word at the caret. */
export function formatEditor(el: HTMLTextAreaElement, op: FormatOp) {
  const s = selOf(el);
  if (op === "bold" && s.start === s.end) {
    const before = /[^\s*]*$/.exec(s.text.slice(0, s.start))![0].length;
    const after = /^[^\s*]*/.exec(s.text.slice(s.end))![0].length;
    if (!before && !after) return type(el, { text: `${s.text.slice(0, s.start)}****${s.text.slice(s.start)}`, start: s.start + 2, end: s.start + 2 });
    s.start -= before;
    s.end += after;
  }
  type(el, apply(op, s, !has(op, s)));
}
/** Enter in a list; false when it is an ordinary new line. */
export function enterInList(el: HTMLTextAreaElement): boolean {
  const next = nextPoint(selOf(el));
  if (!next || next.text.length > MAX_TEXT) return false;
  type(el, next);
  return true;
}

const ALIGN = { left: ["left", AlignLeft, "center"], center: ["centre", AlignCenter, "right"], right: ["right", AlignRight, "left"] } as const;

/** Bold, bullets, checkboxes and where the text stands. */
export function FormatControls({ items, onFormat, onStyle }: { items: BoardItem[]; onFormat: (op: FormatOp) => void; onStyle: (patch: (i: BoardItem) => Partial<BoardItem>) => void }) {
  const texts = items.filter(hasFormat);
  if (!texts.length) return null;
  const [now, Icon, next] = ALIGN[alignNow(texts[0]!)];
  const button = (op: FormatOp, label: string, title: string, icon: React.ReactNode) => (
    <button type="button" className="btn icon sm ghost" aria-label={label} title={title} onClick={() => onFormat(op)}>
      {icon}
    </button>
  );
  return (
    <>
      {button("bold", "Bold", `Bold (${MOD} B while editing)`, <Bold />)}
      {button("bullet", "Bullet list", "Bullet list: each line is a point", <List />)}
      {button("check", "Checklist", "Checklist: each line gets a box to tick", <ListChecks />)}
      <button
        type="button"
        className="btn icon sm ghost"
        aria-label={`Text ${now}: change to ${ALIGN[next][0]}`}
        title={`Text ${now}. Click for ${ALIGN[next][0]}`}
        onClick={() => onStyle((i) => (hasFormat(i) ? { style: { ...i.style, align: next === defaultAlign(i) ? undefined : next } } : {}))}
      >
        <Icon />
      </button>
    </>
  );
}
