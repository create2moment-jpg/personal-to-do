/** Groups on a board: items that are selected and moved as one (no React). A group is an id in the items' `style.group`; there is one
 *  level, so grouping a group with something else makes one larger group. */
import { type BoardItem, isBox, newId } from "./board";
import { isLoose } from "./boardArrows";

export const groupOf = (i: BoardItem): string | null => (typeof i.style?.group === "string" && i.style.group ? i.style.group : null);

/** These items, with everything that is grouped with them. */
export function withGroups(ids: Iterable<string>, items: BoardItem[]): Set<string> {
  const out = new Set(ids);
  const groups = new Set(items.filter((i) => out.has(i.id)).flatMap((i) => groupOf(i) ?? []));
  if (groups.size) for (const i of items) if (groups.has(groupOf(i) ?? "")) out.add(i.id);
  return out;
}

/** The groups that some of these items are in, each with all its items (one that is left alone is no group). */
export function groupsOf(ids: ReadonlySet<string>, items: BoardItem[]): BoardItem[][] {
  const groups = new Map<string, BoardItem[]>();
  for (const i of items) {
    const g = groupOf(i);
    if (!g) continue;
    const members = groups.get(g);
    if (members) members.push(i);
    else groups.set(g, [i]);
  }
  return [...groups.values()].filter((m) => m.length > 1 && m.some((i) => ids.has(i.id)));
}

/** What can be in a group: arrows on items follow those anyway, and comments belong to their item. */
const groupable = (i: BoardItem) => isBox(i) || isLoose(i);

/** Put these items into one group; null when there is nothing to do. */
export function group(items: BoardItem[], ids: ReadonlySet<string>): BoardItem[] | null {
  const chosen = items.filter((i) => ids.has(i.id) && groupable(i));
  if (chosen.length < 2) return null;
  const now = groupOf(chosen[0]!);
  if (now && chosen.every((i) => groupOf(i) === now)) return null;
  const id = newId();
  const members = new Set(chosen.map((i) => i.id));
  return items.map((i) => (members.has(i.id) ? { ...i, style: { ...i.style, group: id } } : i));
}

/** Take apart the groups these items are in; null when they are in none. */
export function ungroup(items: BoardItem[], ids: ReadonlySet<string>): BoardItem[] | null {
  const members = new Set(groupsOf(ids, items).flat().map((i) => i.id));
  if (!members.size) return null;
  return items.map((i) => (members.has(i.id) ? { ...i, style: { ...i.style, group: undefined } } : i));
}

/** Copies are a group of their own; a copy of one item of a group is in none. */
export function regroup(copies: BoardItem[]): BoardItem[] {
  const count = new Map<string, number>();
  for (const i of copies) if (groupOf(i)) count.set(groupOf(i)!, (count.get(groupOf(i)!) ?? 0) + 1);
  const next = new Map([...count].map(([g, n]) => [g, n > 1 ? newId() : undefined]));
  return copies.map((i) => (groupOf(i) ? { ...i, style: { ...i.style, group: next.get(groupOf(i)!) } } : i));
}
