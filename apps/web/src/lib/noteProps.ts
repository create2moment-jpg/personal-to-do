/** Properties of notes and tables of notes (B-068): the calls, and the pure rules of sorting, grouping and filtering. */
import { queryOptions } from "@tanstack/react-query";
import { request } from "./api";
import type { NoteValuesOut, PropertyOut, PropertyType, TableRowOut, TableSettings } from "./api.gen";
import { filterParams, hidesArchived, type NoteFilter } from "./noteHomes";

export type Value = string | number | boolean | null;
export type Property = PropertyOut;
export type Row = TableRowOut;
export type Settings = Required<TableSettings>;
export type Filter = Settings["filters"][number];
export interface Person {
  id: string;
  name: string;
}

export const TYPES: [PropertyType, string][] = [
  ["choice", "Choice"],
  ["person", "Person"],
  ["date", "Date"],
  ["text", "Text"],
  ["number", "Number"],
  ["yesno", "Yes / no"],
];
export const GROUPABLE: PropertyType[] = ["choice", "person", "yesno"];
export const NO_SETTINGS: Settings = { mode: "list", columns: null, sort: null, group: null, filters: [] };

const base = "/api/notes/properties";
const one = (p: string) => `${base}/${p}`;
export const propsApi = {
  list: () => request<Property[]>("GET", base),
  add: (name: string, type: PropertyType) => request<Property>("POST", base, { name, type }),
  starters: () => request<Property[]>("POST", `${base}/starters`),
  update: (id: string, changes: { name?: string; type?: PropertyType }) => request<Property>("PATCH", one(id), changes),
  // a count of locked notes needs the lock: ask for the password, as a change would
  use: (id: string) => request<{ notes: number }>("GET", `${one(id)}/use`, undefined, false, true),
  remove: (id: string) => request<{ notes: number }>("DELETE", one(id)),
  restore: (id: string) => request<Property>("POST", `${one(id)}/restore`),
  addOption: (id: string, name: string, color: string) => request<Property>("POST", `${one(id)}/options`, { name, color }),
  updateOption: (id: string, option: string, changes: { name?: string; color?: string }) => request<Property>("PATCH", `${one(id)}/options/${option}`, changes),
  removeOption: (id: string, option: string, replace_with: string | null) => request<{ property: Property; changed: string[] }>("POST", `${one(id)}/options/${option}/remove`, { replace_with }),
  restoreOption: (id: string, option: Property["options"][number], notes: string[], replaced_with: string | null) =>
    request<Property>("POST", `${one(id)}/options/${option.id}/restore`, { notes, replaced_with, name: option.name, color: option.color }),
  values: (note: string) => request<NoteValuesOut>("GET", `/api/notes/${note}/properties`),
  set: (note: string, id: string, value: Value, was: Value, undo = false, choice?: { name: string; color: string }) => request<{ value: Value }>("PUT", `/api/notes/${note}/properties/${id}`, { value, was, undo, choice }),
  table: (f: NoteFilter) => request<Row[]>("GET", `/api/notes/table?${filterParams(f, { hide_archived: hidesArchived(f) })}`),
  tables: () => request<Record<string, TableSettings>>("GET", "/api/notes/tables"),
  setTable: (place: string, settings: Settings) => request<void>("PUT", `/api/notes/tables/${place}`, settings),
};

export const PROPS_KEY = ["note-property-defs"] as const;
export const TABLES_KEY = ["note-table-settings"] as const;
export const propsQuery = queryOptions({ queryKey: PROPS_KEY, queryFn: propsApi.list });
export const tablesQuery = queryOptions({ queryKey: TABLES_KEY, queryFn: propsApi.tables });
export const valuesQuery = (note: string) => queryOptions({ queryKey: ["note-props", note], queryFn: () => propsApi.values(note) });
/** Under "notes": what changes a list of notes reads the table again too. */
export const tableQuery = (f: NoteFilter) => queryOptions({ queryKey: ["notes", "table", filterParams(f)], queryFn: () => propsApi.table(f) });

export const complete = (s: TableSettings | undefined): Settings => ({ ...NO_SETTINGS, ...s });

// ------------------------------------------------------------ which table a note belongs to

/** The places whose table counts for a note, nearest first: its folder and those above, or its project or home. */
export function placeChain(n: { home?: string; project_id?: string | null; area_id?: string | null }, areas: { id: string; parent_id: string | null }[]): string[] {
  const out: string[] = [];
  if (n.home === "area") {
    for (let id = n.area_id; id && !out.includes(`area:${id}`); id = areas.find((a) => a.id === id)?.parent_id) out.push(`area:${id}`);
  }
  if (n.home === "project" && n.project_id) out.push(`project:${n.project_id}`);
  out.push(`home:${n.home ?? "inbox"}`);
  return out;
}

/** The columns of the nearest of these places that has a table. */
export function tableColumns(chain: string[], tables: Record<string, TableSettings>, props: Property[]): string[] {
  const place = chain.find((p) => tables[p]);
  if (!place) return [];
  const columns = tables[place]!.columns;
  return columns ? columns.map((c) => c.id) : props.map((p) => p.id);
}

// ------------------------------------------------------------ values as words

/** A locked note may hold a choice its property no longer has: shown for it, never offered. */
export function withChoices(p: Property, choices: Row["choices"][]): Property {
  const more = new Map(choices.flatMap((c) => (c[p.id] && !p.options.some((o) => o.id === c[p.id]!.id) ? [[c[p.id]!.id, c[p.id]!] as const] : [])));
  return more.size ? { ...p, options: [...p.options, ...more.values()] } : p;
}

/**
 * A typed number, when there is one way to read it; else null. "1,5" is one and a half and "1,000,000" a million, but
 * "1,000" may be either, so it is not guessed. A lone dot is the decimal mark, as numbers are shown here.
 */
export function parseNumber(typed: string): number | null {
  let t = typed.trim();
  if (/^[+-]?\d{1,3}(\s\d{3})+([.,]\d+)?$/.test(t)) t = t.replace(/\s/g, "");
  if (/^[+-]?[1-9]\d{0,2}((,\d{3}){2,}(\.\d+)?|(,\d{3})+\.\d+)$/.test(t)) t = t.replace(/,/g, "");
  else if (/^[+-]?[1-9]\d{0,2}((\.\d{3}){2,}(,\d+)?|(\.\d{3})+,\d+)$/.test(t)) t = t.replace(/\./g, "").replace(",", ".");
  else if (/^[+-]?\d*,\d+$/.test(t) && !/^[+-]?[1-9]\d{0,2},\d{3}$/.test(t)) t = t.replace(",", ".");
  const n = /^[+-]?(\d+(\.\d*)?|\.\d+)(e[+-]?\d+)?$/i.test(t) ? Number(t) : NaN;
  return Number.isFinite(n) ? n : null;
}

export function valueText(p: Property, v: Value | undefined, people: Person[]): string {
  if (v === undefined || v === null) return "";
  if (p.type === "choice") return p.options.find((o) => o.id === v)?.name ?? String(v);
  if (p.type === "person") return people.find((x) => x.id === v)?.name ?? "Former person";
  if (p.type === "yesno") return v ? "Yes" : "No";
  if (p.type === "date" && typeof v === "string") {
    const d = new Date(`${v}T12:00:00`);
    return Number.isNaN(d.getTime()) ? v : d.toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" });
  }
  return String(v);
}

// ------------------------------------------------------------ filters

const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;

export function passes(v: Value | undefined, f: Filter, today: Date): boolean {
  const has = v !== undefined && v !== null;
  if (f.op === "empty") return !has;
  if (!has) return false;
  if (f.op === "is") return v === f.value;
  const day = String(v);
  if (f.op === "overdue") return day < iso(today);
  if (f.op === "before") return day < String(f.value);
  if (f.op === "after") return day > String(f.value);
  const monday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - ((today.getDay() + 6) % 7), 12);
  const sunday = new Date(monday.getFullYear(), monday.getMonth(), monday.getDate() + 6, 12);
  return day >= iso(monday) && day <= iso(sunday);
}

/** The rows the filters leave. A sealed row says nothing about its values, so any filter hides it. A filter on a property
 * that is gone does nothing. */
export function filtered(rows: Row[], filters: Filter[], props: Property[], today = new Date()): Row[] {
  const on = filters.filter((f) => props.some((p) => p.id === f.property));
  if (!on.length) return rows;
  return rows.filter((r) => !r.sealed && on.every((f) => passes(r.values[f.property], f, today)));
}

export function filterText(f: Filter, p: Property, people: Person[]): string {
  const said = { empty: "is empty", overdue: "is overdue", week: "is this week", before: "before", after: "after", is: "is" }[f.op];
  const what = f.op === "is" || f.op === "before" || f.op === "after" ? ` ${valueText(p, f.value as Value, people)}` : "";
  return `${p.name} ${said}${what}`;
}

// ------------------------------------------------------------ sorting and grouping

/** Where a value stands among those of its property: by choice order, by name, or by itself. */
function rank(p: Property, v: Value, people: Person[]): number | string {
  if (p.type === "choice") return p.options.findIndex((o) => o.id === v);
  if (p.type === "person") return valueText(p, v, people).toLocaleLowerCase();
  if (p.type === "number" || p.type === "yesno") return Number(v);
  return String(v).toLocaleLowerCase();
}

const order = (a: number | string, b: number | string) => (typeof a === "number" && typeof b === "number" ? a - b : String(a).localeCompare(String(b), undefined, { numeric: true }));

/** Sorted by one column. Whatever the direction, sealed rows come after the values and empty ones last. */
export function sorted(rows: Row[], sort: Settings["sort"], props: Property[], people: Person[]): Row[] {
  if (!sort) return rows;
  const way = sort.dir === "desc" ? -1 : 1;
  const p = props.find((x) => x.id === sort.key);
  if (!p) {
    if (sort.key === "title") return [...rows].sort((a, b) => way * order(a.title.toLocaleLowerCase(), b.title.toLocaleLowerCase()));
    if (sort.key === "updated") return [...rows].sort((a, b) => way * order(a.updated_at, b.updated_at));
    return rows;
  }
  const keyed = rows.map((row) => {
    const v = row.values[p.id];
    const has = v !== undefined && v !== null;
    return { row, group: row.sealed ? 1 : has ? 0 : 2, key: has ? rank(p, v, people) : 0 };
  });
  keyed.sort((a, b) => a.group - b.group || way * order(a.key, b.key));
  return keyed.map((k) => k.row);
}

export interface Group {
  key: string;
  label: string;
  /** What a new note in this group gets; undefined: nothing can be given (locked). */
  value: Value | undefined;
  rows: Row[];
}

/** One group per value (choices in their order), then "Locked", then "No value". Empty choices show too, to add into. */
export function grouped(rows: Row[], p: Property, people: Person[]): Group[] {
  const groups = new Map<string, Group>();
  const at = (value: Value | undefined, label: string) => {
    const key = value === undefined ? "locked" : JSON.stringify(value);
    let g = groups.get(key);
    if (!g) groups.set(key, (g = { key, label, value, rows: [] }));
    return g;
  };
  const fixed: Value[] = p.type === "choice" ? p.options.filter((o) => !o.gone).map((o) => o.id) : p.type === "yesno" ? [true, false] : [];
  for (const v of fixed) at(v, valueText(p, v, people));
  for (const r of rows) {
    if (r.sealed) continue;
    const v = r.values[p.id] ?? null;
    if (v !== null) at(v, valueText(p, v, people)).rows.push(r);
  }
  const out = [...groups.values()];
  if (p.type === "person") out.sort((a, b) => a.label.localeCompare(b.label));
  const sealed = rows.filter((r) => r.sealed);
  if (sealed.length) out.push({ key: "locked", label: "Locked", value: undefined, rows: sealed });
  out.push({ key: "null", label: "No value", value: null, rows: rows.filter((r) => !r.sealed && (r.values[p.id] ?? null) === null) });
  return out;
}
