import type { TaskItemIn, ToNoteIn, ToTasksIn } from "../../../lib/api.gen";
import { type BoardItem, type CardRef, inside, itemText } from "../../../lib/board";
import { plainWords } from "../../../lib/boardFormat";
import type { TaskKind } from "../../../lib/types";
import { formatMinutes, parseDuration } from "../../../lib/util";

/** What "Turn into…" shows before anything is saved (B-059). */
export type Kind = "tasks" | "note" | "project";

/** One task to be made, as the preview shows it. */
export interface Row {
  id: string;
  /** The item's revision when the preview was made: if it changed since, the server refuses. */
  base?: string;
  /** All words of the item. What the title leaves out goes into the task's description. */
  words: string;
  on: boolean;
  title: string;
  day: string;
  time: string;
}

export interface Draft {
  /** Which items the draft is about. */
  of: string;
  kind: Kind;
  rows: Row[];
  /** What goes into a note, in words; `silent` counts what has none. */
  words: { id: string; text: string }[];
  silent: { image: number; drawing: number };
  frameId: string | null;
  itemIds: string[];
  project: string;
  name: string;
  title: string;
  /** What the tasks are filed under: nothing, an epic or story that exists, or a new one. */
  under: "" | "found" | "new";
  parent: { id: string; kind: TaskKind; path: string } | null;
  newKind: "epic" | "story";
  newTitle: string;
  edited: boolean;
}

const TASKABLE = ["sticky", "text", "shape"];
const MAX_TITLE = 200;
const line = (s: string) => Array.from(s.replace(/\s+/g, " ").trim()).slice(0, MAX_TITLE).join("");
/** The first line with words: the title a task starts with. */
export const firstLine = (text: string) => line(plainWords(text).split("\n").find((l) => l.trim()) ?? "");

/** Rows top to bottom, then left to right; stickies of about the same height are one row. */
export function inReadingOrder(items: BoardItem[]): BoardItem[] {
  const rows: BoardItem[][] = [];
  for (const i of [...items].sort((a, b) => a.y - b.y || a.x - b.x)) {
    const row = rows[rows.length - 1];
    if (row && i.y < row[0]!.y + row[0]!.h / 2) row.push(i);
    else rows.push([i]);
  }
  return rows.flatMap((r) => r.sort((a, b) => a.x - b.x));
}

/** The chosen items, and everything inside a chosen frame. */
export function chosen(items: BoardItem[], sel: ReadonlySet<string>): BoardItem[] {
  const frames = items.filter((i) => sel.has(i.id) && i.kind === "frame");
  return items.filter((i) => i.kind !== "comment" && (sel.has(i.id) || (i.kind !== "connector" && frames.some((f) => f !== i && inside(f, i) && (i.kind !== "frame" || i.w * i.h < f.w * f.h)))));
}

/** Is there anything here with words that could become something? */
export const canTurn = (items: BoardItem[], sel: ReadonlySet<string>, refs: Record<string, CardRef>) =>
  sel.size > 0 && chosen(items, sel).some((i) => i.kind !== "connector" && i.kind !== "frame" && !!itemText(i, refs).trim());

export function makeDraft(items: BoardItem[], sel: ReadonlySet<string>, refs: Record<string, CardRef>, board: string, minutes: number): Draft {
  const all = chosen(items, sel);
  const picked = items.filter((i) => sel.has(i.id));
  const frame = picked.length === 1 && picked[0]!.kind === "frame" ? picked[0]! : null;
  const boxes = inReadingOrder(all.filter((i) => i.kind !== "connector"));
  const rows = boxes
    .filter((i) => TASKABLE.includes(i.kind) && i.text.trim())
    .map((i): Row => ({ id: i.id, base: i.updated_at, words: i.text, on: true, title: firstLine(i.text), day: "", time: minutes > 0 ? formatMinutes(minutes) : "" }));
  const name = line(frame?.text ?? "") || line(board);
  return {
    of: [...sel].sort().join(" "),
    kind: rows.length ? "tasks" : "note",
    rows,
    words: boxes.filter((i) => i !== frame && itemText(i, refs).trim()).map((i) => ({ id: i.id, text: itemText(i, refs).trim() })),
    silent: { image: boxes.filter((i) => i.kind === "image").length, drawing: boxes.filter((i) => i.kind === "drawing").length },
    frameId: frame?.id ?? null,
    itemIds: all.map((i) => i.id),
    project: "",
    name,
    title: name,
    under: "",
    parent: null,
    newKind: "epic",
    newTitle: "",
    edited: false,
  };
}

/** The items may have changed since the draft was made: take their words again, keep what the person wrote. */
export function refreshDraft(old: Draft, now: Draft): Draft {
  const before = new Map(old.rows.map((r) => [r.id, r]));
  return {
    ...now,
    kind: now.rows.length ? old.kind : "note",
    project: old.project,
    name: old.name,
    title: old.title,
    under: old.under,
    parent: old.parent,
    newKind: old.newKind,
    newTitle: old.newTitle,
    edited: old.edited,
    rows: now.rows.map((r) => {
      const was = before.get(r.id);
      return was ? { ...was, base: r.base, words: r.words, title: was.title === firstLine(was.words) ? r.title : was.title } : r;
    }),
  };
}

/** What to send, or what is still wrong with it, in words for the person. */
export function tasksRequest(d: Draft, allowLocked: boolean): { body: Omit<ToTasksIn, "key"> } | { problem: string } {
  const rows = d.rows.filter((r) => r.on);
  if (!rows.length) return { problem: "Choose at least one task." };
  if (rows.length > 500) return { problem: "That is more than 500 at once. Choose fewer." };
  const items: TaskItemIn[] = [];
  for (const r of rows) {
    const title = line(r.title);
    if (!title) return { problem: "Every task needs a title." };
    const minutes = r.time.trim() ? parseDuration(r.time) : null;
    if (r.time.trim() && minutes === null) return { problem: `“${r.time}” is not a duration. Write 30, 45m or 1h 30m.` };
    items.push({ id: r.id, base: r.base ?? null, title, day: r.day || null, minutes });
  }
  const project = d.kind === "project" ? { new_project: line(d.name) } : { project_id: d.project || null };
  if (d.kind === "project" && !project.new_project) return { problem: "Give the project a name." };
  if (d.under === "found" && !d.parent) return { problem: "Choose the epic or story, or set it to No." };
  if (d.under === "new" && !line(d.newTitle)) return { problem: `Give the new ${d.newKind} a name.` };
  const parent = d.under === "found" ? { parent_id: d.parent!.id } : d.under === "new" ? { new_parent: { kind: d.newKind, title: line(d.newTitle) } } : {};
  return { body: { items, ...project, ...parent, allow_locked: allowLocked } };
}

export function noteRequest(d: Draft, allowLocked: boolean): { body: Omit<ToNoteIn, "key"> } | { problem: string } {
  if (!line(d.title)) return { problem: "Give the note a title." };
  if (!d.frameId && d.itemIds.length > 500) return { problem: "That is more than 500 at once. Choose fewer." };
  const from = d.frameId ? { frame_id: d.frameId } : { item_ids: d.itemIds };
  return { body: { ...from, title: line(d.title), project_id: d.project || null, allow_locked: allowLocked } };
}

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** "2 pictures and 1 drawing have no words, so they are not in the note." */
export function leftOutText(left: Record<string, number>): string {
  const names: Record<string, string> = { image: "picture", drawing: "drawing", arrow: "loose arrow" };
  const parts = Object.entries(left).filter(([, n]) => n > 0).map(([k, n]) => count(n, names[k] ?? k));
  if (!parts.length) return "";
  const one = Object.values(left).reduce((a, b) => a + b, 0) === 1;
  return `${parts.join(" and ")} ${one ? "has no words, so it is" : "have no words, so they are"} not in the note.`;
}

export function undoneText(r: { undone: number; kept: { title: string; reason: string }[] }): { title: string; description?: string } {
  if (!r.kept.length) return { title: "Taken back" };
  const shown = r.kept.slice(0, 3).map((k) => `“${k.title}” stays: ${k.reason}.`);
  if (r.kept.length > 3) shown.push(`${r.kept.length - 3} more stay too.`);
  return { title: r.undone ? `Taken back, except ${count(r.kept.length, "thing")}` : "Nothing was taken back", description: shown.join(" ") };
}
