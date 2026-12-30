import { apiError, request } from "./api";
import { apiFetch } from "./bind";
import type { NoteKind, NoteSummary, Project } from "./types";

/** Homes of notes, areas and saved views: the data and the pure rules (no React here). */

export type HomeId = "inbox" | "project" | "area" | "library" | "archive";

/** One complete home: which project or area goes with it. */
export interface Placement {
  home: HomeId;
  project_id?: string | null;
  area_id?: string | null;
}
export type PlacedNote = Placement & { id: string };

export interface NoteArea {
  id: string;
  name: string;
  parent_id: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  /** Notes directly in it (not in its sub-folders). */
  count: number;
}

export type DateField = "updated" | "created" | "opened";

/** What a list or a saved view shows; every part that is set must match. The same names as the API. */
export interface NoteFilter {
  home?: HomeId;
  project_id?: string;
  area_id?: string;
  kind?: NoteKind;
  tags?: string[];
  person_id?: string;
  text?: string;
  starred?: boolean;
  date_field?: DateField;
  date_range?: string;
  date_from?: string;
  date_to?: string;
}

export interface NoteView {
  id: string;
  name: string;
  filter: NoteFilter;
  position: number;
}

export interface Homes {
  homes: { home: HomeId; name: string; standard_name: string; count: number }[];
  projects: (Project & { count: number })[];
  areas: NoteArea[];
  views: NoteView[];
}

export interface Moved {
  moved: number;
  before: PlacedNote[];
  missing: string[];
  /** After an Undo: their old place is gone, so they are in the Inbox. */
  inbox: string[];
}
export type AreaDeleted = Moved & { areas: NoteArea[] };

/** A step that reshaped the folders, as what was there before; sent back, it is undone. */
export interface Restructured {
  /** What the folder or project is called now. */
  name: string;
  moved: number;
  before: PlacedNote[];
  areas: Omit<NoteArea, "count">[];
  views: NoteView[];
  renamed: Record<string, string>;
  new_areas: string[];
  new_project: string | null;
  /** Boards that changed folder with it, and where they were. */
  boards: PlacedNote[];
}
export interface Undone {
  moved: number;
  missing: string[];
  /** Made by the step, but in use by now: they stay. */
  kept: string[];
  /** Their old place is gone: they are in the Inbox. */
  inbox: string[];
}
export type SameName = "refuse" | "merge" | "keep";

export type NoteSort = "updated" | "created" | "title";
export const SORTS: [NoteSort, string][] = [
  ["updated", "Last changed"],
  ["created", "Newest first"],
  ["title", "Title A–Z"],
];

/** Periods a view can use; the ids are the server's. */
export const DATE_RANGES: [string, string][] = [
  ["today", "Today"],
  ["week", "This week"],
  ["7d", "Last 7 days"],
  ["30d", "Last 30 days"],
  ["90d", "Last 3 months"],
  ["365d", "Last 12 months"],
  ["older_30d", "More than a month ago"],
  ["older_180d", "More than 6 months ago"],
  ["older_365d", "More than a year ago"],
];

export const HOMES_KEY = ["notes", "homes"] as const;

export function filterParams(f: NoteFilter, more: Record<string, string | number | boolean | undefined> = {}): string {
  const p = new URLSearchParams();
  const { tags = [], ...rest } = f;
  for (const [k, v] of Object.entries({ ...rest, ...more })) if (v !== undefined && v !== null && v !== "") p.set(k, String(v));
  for (const t of tags) p.append("tag", t);
  return p.toString();
}

export const homesApi = {
  homes: () => request<Homes>("GET", "/api/notes/homes"),
  renameHome: (home: HomeId, name: string) => request<Homes>("PUT", `/api/notes/homes/${home}/name`, { name }),
  move: (items: PlacedNote[], undo = false) => request<Moved>("POST", "/api/notes/move", { items, undo }),
  archiveProject: (id: string) => request<Moved>("POST", `/api/notes/projects/${id}/archive`),
  addArea: (name: string, parent_id: string | null = null) => request<NoteArea>("POST", "/api/notes/areas", { name, parent_id }),
  updateArea: (id: string, changes: { name?: string }) => request<NoteArea>("PATCH", `/api/notes/areas/${id}`, changes),
  deleteArea: (id: string, to: Placement | null) => request<AreaDeleted>("POST", `/api/notes/areas/${id}/delete`, { to }),
  moveArea: (id: string, to: { parent_id: string | null; before: string | null; same_name?: SameName }) => request<Restructured>("POST", `/api/notes/areas/${id}/move`, to),
  mergeArea: (id: string, into: string) => request<Restructured>("POST", `/api/notes/areas/${id}/merge`, { into }),
  areaToProject: (id: string) => request<Restructured>("POST", `/api/notes/areas/${id}/project`),
  projectToArea: (id: string) => request<Restructured>("POST", `/api/notes/projects/${id}/area`, {}),
  moveAll: (source: Placement, to: Placement, sub_folders: boolean) => request<Restructured>("POST", "/api/notes/move-all", { source, to, sub_folders }),
  undo: (was: Restructured) => request<Undone>("POST", "/api/notes/restructure/undo", was),
  restoreAreas: (d: AreaDeleted) => request<Undone>("POST", "/api/notes/areas/restore", { areas: d.areas, before: d.before }),
  addView: (name: string, filter: NoteFilter) => request<NoteView>("POST", "/api/notes/views", { name, filter }),
  updateView: (id: string, changes: { name?: string; filter?: NoteFilter; position?: number }) => request<NoteView>("PATCH", `/api/notes/views/${id}`, changes),
  deleteView: (id: string) => request<void>("DELETE", `/api/notes/views/${id}`),
  opened: (id: string) => request<void>("POST", `/api/notes/${id}/opened`),
  /** One page of a list with the number of all matches. */
  page: async (f: NoteFilter, o: { sort?: NoteSort; hide_archived?: boolean; limit: number; offset: number }) => {
    const res = await apiFetch(`/api/notes?${filterParams(f, o)}`);
    if (!res.ok) throw await apiError(res);
    return { items: (await res.json()) as NoteSummary[], total: Number(res.headers.get("X-Total-Count") ?? 0) };
  },
};

// ------------------------------------------------------------------ places: what the list shows

/** What is chosen on the left, as a short text (kept per browser): "all", "home:inbox", "project:<id>", "area:<id>",
 * "view:week", "view:unopened", "person:<id>" or "own:<id>". */
export type PlaceId = string;

export const BUILT_IN_VIEWS: { id: PlaceId; name: string; filter: NoteFilter }[] = [
  { id: "view:week", name: "This week", filter: { date_range: "week" } },
  { id: "view:unopened", name: "Not opened in 6 months", filter: { date_field: "opened", date_range: "older_180d" } },
];

const rest = (place: PlaceId) => place.slice(place.indexOf(":") + 1);

/** The filter of a place, or null when what it points to is gone. `people`: undefined while they load. */
export function placeFilter(place: PlaceId, homes: Homes | undefined, people?: { id: string }[]): NoteFilter | null {
  if (place === "all") return {};
  const id = rest(place);
  if (place.startsWith("home:")) return { home: id as HomeId };
  if (place.startsWith("view:")) return BUILT_IN_VIEWS.find((v) => v.id === place)?.filter ?? null;
  if (place.startsWith("person:")) return people && !people.some((p) => p.id === id) ? null : { person_id: id };
  if (place.startsWith("project:")) return homes && !homes.projects.some((p) => p.id === id) ? null : { home: "project", project_id: id };
  if (place.startsWith("area:")) return homes && !homes.areas.some((a) => a.id === id) ? null : { home: "area", area_id: id };
  if (place.startsWith("own:")) return homes ? (homes.views.find((v) => v.id === id)?.filter ?? null) : {};
  return null;
}

/** What a view points to and is not there any more (null: all is well, or not known yet). */
export function goneFrom(f: NoteFilter, homes: Homes | undefined): "folder" | "project" | null {
  if (f.area_id && homes && !homes.areas.some((a) => a.id === f.area_id)) return "folder";
  if (f.project_id && homes && !homes.projects.some((p) => p.id === f.project_id)) return "project";
  return null;
}

export const homeName = (homes: Homes | undefined, home: HomeId): string => homes?.homes.find((h) => h.home === home)?.name ?? { inbox: "Inbox", project: "Projects", area: "Folders", library: "Library", archive: "Archive" }[home];

export function placeTitle(place: PlaceId, homes: Homes | undefined, people: { id: string; name: string }[] = []): string {
  const id = rest(place);
  if (place.startsWith("home:")) return homeName(homes, id as HomeId);
  if (place.startsWith("view:")) return BUILT_IN_VIEWS.find((v) => v.id === place)?.name ?? "Notes";
  if (place.startsWith("person:")) return people.find((p) => p.id === id)?.name ?? "Person";
  if (place.startsWith("project:")) return homes?.projects.find((p) => p.id === id)?.name ?? "Project";
  if (place.startsWith("area:")) return homes?.areas.find((a) => a.id === id)?.name ?? "Folder";
  if (place.startsWith("own:")) return homes?.views.find((v) => v.id === id)?.name ?? "View";
  return "All notes";
}

/** Where "New" puts a note: in the home that is on screen; from a view, the Archive or anywhere else in the Inbox. */
export function newNotePlace(f: NoteFilter): Placement {
  if (f.project_id && (!f.home || f.home === "project")) return { home: "project", project_id: f.project_id };
  if (f.area_id && (!f.home || f.home === "area")) return { home: "area", area_id: f.area_id };
  return { home: f.home === "library" ? "library" : "inbox" };
}

/** A view's filter with the quick filters on top. */
export function withQuick(f: NoteFilter, quick: { kind?: NoteKind; tag?: string; starred?: boolean; text?: string }): NoteFilter {
  const tags = [...new Set([...(f.tags ?? []), ...(quick.tag ? [quick.tag] : [])])];
  const text = [f.text, quick.text?.trim()].filter(Boolean).join(" ");
  return { ...f, ...(quick.kind ? { kind: quick.kind } : {}), ...(quick.starred ? { starred: true } : {}), ...(tags.length ? { tags } : {}), ...(text ? { text } : {}) };
}

/** Archived notes stay out of lists; the Archive itself and a text search show them. */
export const hidesArchived = (f: NoteFilter): boolean => !f.home && !f.text;

// ------------------------------------------------------------------ areas

export interface AreaRow extends NoteArea {
  depth: number;
  /** Names from the top, this one included. */
  path: string[];
  /** Notes in it and in its sub-folders. */
  total: number;
  hasChildren: boolean;
}

/** The areas as rows in tree order. An area whose parent is missing is shown at the top, never hidden. */
export function areaRows(areas: NoteArea[]): AreaRow[] {
  const known = new Set(areas.map((a) => a.id));
  const children = new Map<string | null, NoteArea[]>();
  for (const a of areas) {
    const parent = a.parent_id && known.has(a.parent_id) ? a.parent_id : null;
    children.set(parent, [...(children.get(parent) ?? []), a]);
  }
  const walk = (parent: string | null, depth: number, path: string[]): AreaRow[] =>
    (children.get(parent) ?? []).flatMap((a) => {
      const below = walk(a.id, depth + 1, [...path, a.name]);
      const direct = below.filter((b) => b.depth === depth + 1);
      return [{ ...a, depth, path: [...path, a.name], total: a.count + direct.reduce((n, b) => n + b.total, 0), hasChildren: direct.length > 0 }, ...below];
    });
  return walk(null, 0, []);
}

// ------------------------------------------------------------------ destinations of "Move to…"

export interface Destination {
  /** Unique, and the same text a place on the left has. */
  id: PlaceId;
  label: string;
  /** Where it is ("Folders › Career"), for telling equal names apart and for the search. */
  path: string;
  group: "home" | "project" | "area";
  to: Placement;
  emoji?: string | null;
  depth: number;
}

export function destinations(homes: Homes): Destination[] {
  const simple = (h: HomeId): Destination => ({ id: `home:${h}`, label: homeName(homes, h), path: homeName(homes, h), group: "home", to: { home: h }, depth: 0 });
  return [
    simple("inbox"),
    simple("library"),
    simple("archive"),
    ...homes.projects.filter((p) => p.status !== "archived").map((p): Destination => ({ id: `project:${p.id}`, label: p.name, path: `${homeName(homes, "project")} › ${p.name}`, group: "project", to: { home: "project", project_id: p.id }, emoji: p.emoji, depth: 0 })),
    ...areaRows(homes.areas).map((a): Destination => ({ id: `area:${a.id}`, label: a.name, path: [homeName(homes, "area"), ...a.path].join(" › "), group: "area", to: { home: "area", area_id: a.id }, depth: a.depth })),
  ];
}

/** How well a place fits what was typed; 0 = not at all. Every word must really be there: with a loose match, Enter could
 * send notes to a place nobody meant. */
export function placeScore(label: string, path: string, typed: string): number {
  const plain = (t: string) => t.toLowerCase().normalize("NFD").replace(/\p{M}/gu, "");
  const words = plain(typed).split(/\s+/).filter(Boolean);
  const [l, p] = [plain(label), plain(path)];
  if (!words.every((w) => p.includes(w))) return 0;
  const q = words.join(" ");
  return l === q ? 1 : l.startsWith(q) ? 0.8 : words.every((w) => l.includes(w)) ? 0.6 : 0.3;
}

export const rankPlaces = (all: Destination[], typed: string): Destination[] =>
  all
    .map((d) => ({ d, score: placeScore(d.label, d.path, typed) }))
    .filter((x) => x.score > 0)
    .sort((a, b) => b.score - a.score)
    .map((x) => x.d);

/** A note's home in words, and the place on the left that shows it. */
export function describeHome(n: { home?: HomeId; project_id?: string | null; area_id?: string | null }, homes: Homes | undefined): { id: PlaceId; short: string; path: string } {
  const home = n.home ?? "inbox";
  const root = homeName(homes, home);
  if (home === "project") {
    const p = homes?.projects.find((x) => x.id === n.project_id);
    return p ? { id: `project:${p.id}`, short: p.name, path: `${root} › ${p.name}` } : { id: "home:project", short: root, path: root };
  }
  if (home === "area") {
    const a = homes && areaRows(homes.areas).find((x) => x.id === n.area_id);
    return a ? { id: `area:${a.id}`, short: a.name, path: [root, ...a.path].join(" › ") } : { id: "home:area", short: root, path: root };
  }
  return { id: `home:${home}`, short: root, path: root };
}
