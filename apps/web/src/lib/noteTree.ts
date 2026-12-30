import { areaRows, type Destination, homeName, type Homes, type NoteArea } from "./noteHomes";

/** The rules for reshaping the folder tree of the notes (no React here). The server checks the same rules; these say it
 * while a folder is being dragged, before anything is dropped. */

/** A folder and three levels of sub-folders, as on the server. */
export const MAX_DEPTH = 4;

const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;
export const countNotes = (n: number) => plural(n, "note");
export const countFolders = (n: number) => plural(n, "sub-folder");

/** A name as the server keeps it: one spelling, no outer or double spaces. */
export const cleanName = (name: string): string => name.normalize("NFC").trim().replace(/\s+/g, " ");

/** "GT / V5 release / Data quality check" is three levels. Only a slash with a space beside it splits, so "A/B tests" is one name. */
export const splitLevels = (text: string): string[] => text.split(/\s+\/\s*|\s*\/\s+/);

/** How many levels of folders still fit under `parent` (null: the top). */
export const levelsLeft = (areas: NoteArea[], parent: string | null): number => MAX_DEPTH - depthOf(areas, parent);

export const DEEPEST = `Folders can be ${MAX_DEPTH} levels deep`;

export interface Level {
  name: string;
  /** The folder that is at this level already: it is used, not made again. */
  there: NoteArea | null;
}

/** What "New folder" would do with these names, one inside the other, under `parent`. Empty names are left out. */
export function planFolders(areas: NoteArea[], parent: string | null, names: string[]): Level[] {
  let at: string | null = parent;
  let known = true;
  return names
    .map(cleanName)
    .filter(Boolean)
    .map((name) => {
      const there = (known && areas.find((a) => a.parent_id === at && same(cleanName(a.name), name))) || null;
      if (there) at = there.id;
      else known = false;
      return { name: there?.name ?? name, there };
    });
}

/** A folder and everything under it. */
export function inside(areas: NoteArea[], id: string): Set<string> {
  const out = new Set([id]);
  for (const x of out) for (const a of areas) if (a.parent_id === x) out.add(a.id); // a Set also visits what is added on the way
  return out;
}

const depthOf = (areas: NoteArea[], id: string | null): number => (id ? (areaRows(areas).find((r) => r.id === id)?.depth ?? 0) + 1 : 0);
/** How many levels a folder takes up: 1 without sub-folders. */
const heightOf = (areas: NoteArea[], id: string): number => {
  const ids = inside(areas, id);
  const rows = areaRows(areas).filter((r) => ids.has(r.id));
  return Math.max(...rows.map((r) => r.depth)) - Math.min(...rows.map((r) => r.depth)) + 1;
};

/** Why this folder can't go into `parent` (null: the top); null when it can. */
export function whyNotInto(areas: NoteArea[], id: string, parent: string | null): string | null {
  if (parent === id) return "A folder can’t go into itself";
  if (parent && inside(areas, id).has(parent)) return "A folder can’t go into one of its own sub-folders";
  const height = heightOf(areas, id);
  if (depthOf(areas, parent) + height <= MAX_DEPTH) return null;
  return height > 1 ? `Too deep: it brings ${plural(height - 1, "level")} of sub-folders, and folders can be ${MAX_DEPTH} deep` : `Too deep: ${DEEPEST.toLowerCase()}`;
}

/** Why this folder can't be merged into `target`: its sub-folders would go one level under it. */
export function whyNotMerge(areas: NoteArea[], id: string, target: string): string | null {
  if (inside(areas, id).has(target)) return "A folder can’t be merged into itself";
  return depthOf(areas, target) + heightOf(areas, id) - 1 <= MAX_DEPTH ? null : `Too deep: ${DEEPEST.toLowerCase()}`;
}

/** The folder that already has this name in `parent`. */
export const sameNameIn = (areas: NoteArea[], id: string, parent: string | null): NoteArea | undefined => {
  const me = areas.find((a) => a.id === id);
  return me && areas.find((a) => a.id !== id && a.parent_id === parent && same(a.name, me.name));
};

export interface Spot {
  parent_id: string | null;
  /** The folder it goes in front of; null: last. */
  before: string | null;
}

/** Where a folder one step up or down goes; null at the end of its row. */
export function nudge(areas: NoteArea[], id: string, step: -1 | 1): Spot | null {
  const me = areas.find((a) => a.id === id);
  if (!me) return null;
  const row = areas.filter((a) => a.parent_id === me.parent_id);
  const i = row.indexOf(me) + step;
  if (i < 0 || i >= row.length) return null;
  return { parent_id: me.parent_id, before: (step < 0 ? row[i] : row[i + 1])?.id ?? null };
}

export type Zone = "before" | "inside" | "after";

/** Which part of a row the pointer is on: the edges are between two folders, the middle is the folder. */
export const zoneAt = (y: number, height: number): Zone => (y < height * 0.27 ? "before" : y > height * 0.73 ? "after" : "inside");

export type Drop = Spot & { zone: Zone; refused: string | null; /** It is there already: nothing would change. */ still: boolean };

/** What dropping folder `id` on this row would do. `open`: the row shows its sub-folders, so the line under it is in front of the first one. */
export function dropAt(areas: NoteArea[], id: string, over: NoteArea, zone: Zone, open: boolean): Drop {
  const row = (parent: string | null) => areas.filter((a) => a.parent_id === parent && a.id !== id);
  let spot: Spot;
  if (zone === "inside") spot = { parent_id: over.id, before: null };
  else if (zone === "before") spot = { parent_id: over.parent_id, before: over.id };
  else if (open) spot = { parent_id: over.id, before: row(over.id)[0]?.id ?? null };
  else {
    const siblings = row(over.parent_id);
    spot = { parent_id: over.parent_id, before: siblings[siblings.indexOf(over) + 1]?.id ?? null };
  }
  return { ...spot, zone, refused: whyNotInto(areas, id, spot.parent_id), still: isThere(areas, id, spot, over.id) };
}

/** The folder is at this place already. `over`: a folder dropped on its own edges stays, too. */
export function isThere(areas: NoteArea[], id: string, spot: Spot, over?: string): boolean {
  const me = areas.find((a) => a.id === id);
  if (!me || me.parent_id !== spot.parent_id) return false;
  if (spot.before === id || over === id) return true;
  const row = areas.filter((a) => a.parent_id === me.parent_id);
  return (row[row.indexOf(me) + 1]?.id ?? null) === spot.before;
}

/** The folders another folder can go into, "Folders" (the top) first; for the search in "Move to…". */
export function folderPlaces(homes: Homes, id: string, top: boolean): Destination[] {
  const own = inside(homes.areas, id);
  const root = homeName(homes, "area");
  return [
    ...(top ? [{ id: "home:area", label: root, path: `${root}, at the top`, group: "home", to: { home: "area" }, depth: 0 } as Destination] : []),
    ...areaRows(homes.areas)
      .filter((a) => !own.has(a.id))
      .map((a): Destination => ({ id: `area:${a.id}`, label: a.name, path: [root, ...a.path].join(" › "), group: "area", to: { home: "area", area_id: a.id }, depth: a.depth })),
  ];
}
