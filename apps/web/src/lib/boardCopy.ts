/** Copies of board items (duplicate, paste, Alt+drag), under new ids (no React). */
import { type BoardItem, isBox, newId } from "./board";
import { groupOf, regroup } from "./boardGroups";
import { stepsForCopies } from "./boardSteps";
import { freezeArrows } from "./boardArrows";

/** The chosen items, and the arrows between them: they belong to the picture that is copied. */
export function withArrowsBetween(chosen: BoardItem[], all: BoardItem[]): BoardItem[] {
  const picked = new Set(chosen.map((i) => i.id));
  return [...chosen, ...all.filter((i) => i.kind === "connector" && !picked.has(i.id) && picked.has(i.from_id ?? "") && picked.has(i.to_id ?? ""))];
}

// ---- drawings made from words (lib/diagramBoard) keep their text in `style.drawSrc` on a few boxes. It is the text of the
// whole drawing, so it only goes with a copy of the whole drawing that stays on its board: copying one box must not carry
// the words of the others, least of all off a locked board. Without it the text is written again from the copied boxes.
const drawingKey = (i: BoardItem) => (typeof i.style?.draw === "string" && i.style.draw ? `${i.style.draw}|${groupOf(i) ?? ""}` : null);

/** The drawings of which every box in `all` is among the chosen. */
function wholeDrawings(chosen: BoardItem[], all: BoardItem[]): Set<string> {
  const picked = new Set(chosen.map((i) => i.id));
  const out = new Set(chosen.flatMap((i) => drawingKey(i) ?? []));
  for (const i of all) if (isBox(i) && !picked.has(i.id)) out.delete(drawingKey(i) ?? "");
  return out;
}

/** What goes to the clipboard: the items, without the text of a drawing that is only partly among them. */
export function forClipboard(chosen: BoardItem[], all: BoardItem[]): BoardItem[] {
  const whole = wholeDrawings(chosen, all);
  return chosen.map((i) => {
    if (i.style?.drawSrc === undefined || whole.has(drawingKey(i) ?? "")) return i;
    const { drawSrc: _text, ...style } = i.style;
    return { ...i, style };
  });
}

/** Copies are drawings of their own. Off their board they also lose the text, and any name that is not in the box. */
function ownDrawings(copied: BoardItem[], all: BoardItem[], sameBoard: boolean): BoardItem[] {
  const whole = sameBoard ? wholeDrawings(copied, all) : new Set<string>();
  const ids = new Map<string, string>();
  return copied.map((i) => {
    const key = drawingKey(i);
    if (key === null && i.style?.drawSrc === undefined && i.style?.drawName === undefined) return i;
    const style = { ...i.style };
    if (key !== null) {
      if (!ids.has(key)) ids.set(key, newId());
      style.draw = ids.get(key);
    }
    if (!whole.has(key ?? "")) delete style.drawSrc;
    if (!sameBoard && style.drawName !== undefined) style.drawName = i.text.replace(/\s+/g, " ").trim().slice(0, 200) || undefined;
    return { ...i, style };
  });
}

/** Copies moved by `dx`, `dy`. An arrow chosen without its items keeps its place, with loose ends. `ids`: from each original to its copy. */
export function copyItems(chosen: BoardItem[], all: BoardItem[], dx: number, dy: number, sameBoard = true): { items: BoardItem[]; ids: Map<string, string> } {
  let src = ownDrawings(stepsForCopies(freezeArrows(chosen, all)), all, sameBoard);
  // a place among the slides means nothing on another board (and would put that slide before all of its own)
  if (!sameBoard) src = src.map((i) => (i.style?.slide === undefined ? i : { ...i, style: (({ slide: _place, ...rest }) => rest)(i.style) }));
  const ids = new Map(src.filter((i) => i.kind !== "comment").map((i) => [i.id, newId()]));
  const moved = (i: BoardItem) => ({ ...i, id: ids.get(i.id)!, x: i.x + dx, y: i.y + dy, updated_at: undefined });
  const boxes = src.filter(isBox).map((i) => ({ ...moved(i), z: i.kind === "frame" ? i.z : i.z + 0.5 }));
  const has = (id: string | null) => !id || ids.has(id);
  const links = src.filter((i) => i.kind === "connector" && has(i.from_id) && has(i.to_id)).map((i) => ({ ...moved(i), from_id: i.from_id && ids.get(i.from_id)!, to_id: i.to_id && ids.get(i.to_id)! }));
  return { items: regroup([...boxes, ...links]), ids };
}

/** Speaker notes stay on a locked board: a frame taken from it to another board comes without them. */
export const withoutNotes = (items: BoardItem[]): BoardItem[] => items.map((i) => (i.style?.notes === undefined ? i : { ...i, style: (({ notes: _notes, ...rest }) => rest)(i.style) }));
