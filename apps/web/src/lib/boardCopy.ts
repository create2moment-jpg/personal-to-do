/** Copies of board items (duplicate, paste, Alt+drag), under new ids (no React). */
import { type BoardItem, isBox, newId } from "./board";
import { regroup } from "./boardGroups";
import { stepsForCopies } from "./boardSteps";
import { freezeArrows } from "./boardArrows";

/** The chosen items, and the arrows between them: they belong to the picture that is copied. */
export function withArrowsBetween(chosen: BoardItem[], all: BoardItem[]): BoardItem[] {
  const picked = new Set(chosen.map((i) => i.id));
  return [...chosen, ...all.filter((i) => i.kind === "connector" && !picked.has(i.id) && picked.has(i.from_id ?? "") && picked.has(i.to_id ?? ""))];
}

/** Copies moved by `dx`, `dy`. An arrow chosen without its items keeps its place, with loose ends. `ids`: from each original to its copy. */
export function copyItems(chosen: BoardItem[], all: BoardItem[], dx: number, dy: number): { items: BoardItem[]; ids: Map<string, string> } {
  const src = stepsForCopies(freezeArrows(chosen, all));
  const ids = new Map(src.filter((i) => i.kind !== "comment").map((i) => [i.id, newId()]));
  const moved = (i: BoardItem) => ({ ...i, id: ids.get(i.id)!, x: i.x + dx, y: i.y + dy, updated_at: undefined });
  const boxes = src.filter(isBox).map((i) => ({ ...moved(i), z: i.kind === "frame" ? i.z : i.z + 0.5 }));
  const has = (id: string | null) => !id || ids.has(id);
  const links = src.filter((i) => i.kind === "connector" && has(i.from_id) && has(i.to_id)).map((i) => ({ ...moved(i), from_id: i.from_id && ids.get(i.from_id)!, to_id: i.to_id && ids.get(i.to_id)! }));
  return { items: regroup([...boxes, ...links]), ids };
}
