/** Earlier versions of a board: their words, and what bringing one back would change (no React). */
import type * as Api from "./api.gen";
import type { BoardItem } from "./board";
import { FIELDS } from "./boardSync";
import { clockTime, isoDay, relativeDay } from "./util";

export type BoardVersion = Api.BoardVersionOut;
/** What a save is for, when the board as it was before is worth keeping. */
export type Keep = "tidy" | "draw" | "restore";

const REASONS: Record<string, string> = {
  pause: "Before a new round of work",
  work: "While you were working",
  delete: "Before a large deletion",
  tidy: "Before tidying",
  draw: "Before a drawing was placed",
  restore: "Before a version was brought back",
  import: "As it was imported",
  named: "Kept by you",
};
export const reasonOf = (v: Pick<BoardVersion, "reason">) => REASONS[v.reason] ?? "Kept by the app";
export const titleOf = (v: Pick<BoardVersion, "reason" | "name">) => v.name || reasonOf(v);
export const timeOf = (v: Pick<BoardVersion, "made_at">) => `${relativeDay(isoDay(new Date(v.made_at)))}, ${clockTime(v.made_at)}`;

const same = (a: unknown, b: unknown) => a === b || JSON.stringify(a) === JSON.stringify(b);
const norm = (style: BoardItem["style"]) => JSON.stringify(Object.entries(style).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)));
const sameItem = (a: BoardItem, b: BoardItem) => FIELDS.every((k) => (k === "style" ? norm(a.style) === norm(b.style) : same(a[k], b[k])));

export interface BackTo {
  /** The board as the version has it; what is the same is the very same object, so only the rest is a change. */
  items: BoardItem[];
  /** Items that would come back, change, and go. */
  back: number;
  changed: number;
  gone: number;
}

export function backTo(now: BoardItem[], version: BoardItem[]): BackTo {
  const byId = new Map(now.map((i) => [i.id, i]));
  let back = 0;
  let changed = 0;
  const items = version.map((v) => {
    const cur = byId.get(v.id);
    if (!cur) back++;
    else if (sameItem(cur, v)) return cur;
    else changed++;
    return cur ? { ...v, updated_at: cur.updated_at } : v;
  });
  const kept = new Set(version.map((v) => v.id));
  return { items, back, changed, gone: now.filter((i) => !kept.has(i.id)).length };
}

const some = (n: number, one: string, many: string) => (n ? [`${n} ${n === 1 ? one : many}`] : []);
/** "Bringing it back returns 3 items, changes 2 items and removes 1 item that was added since." */
export function saysBack(d: BackTo): string {
  const parts = [
    ...some(d.back, "item comes back", "items come back"),
    ...some(d.changed, "item changes", "items change"),
    ...some(d.gone, "newer item goes", "newer items go"),
  ];
  if (!parts.length) return "The board is like this now.";
  const last = parts.pop()!;
  return `If you bring it back: ${parts.length ? `${parts.join(", ")} and ${last}` : last}.`;
}
