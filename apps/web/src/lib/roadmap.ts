import type { Rollup, Task, TaskKind, TaskStatus } from "./types";

/** The roadmap levels, outermost first. Mirrors packages/ppos/domain/tasks.py (ALLOWED_PARENT_KINDS). */
export const KINDS: TaskKind[] = ["initiative", "epic", "story", "task"];

export interface KindMeta {
  label: string;
  plural: string;
  /** What "+ ..." adds under an item of this kind. */
  addChild: string;
  blurb: string;
}

export const KIND_META: Record<TaskKind, KindMeta> = {
  initiative: { label: "Initiative", plural: "Initiatives", addChild: "Epic", blurb: "A big outcome that takes months: the why." },
  epic: { label: "Epic", plural: "Epics", addChild: "Story", blurb: "A chunk of an initiative you could ship or finish on its own." },
  story: { label: "Story", plural: "Stories", addChild: "Task", blurb: "One thing someone gets from the epic, in a week or two." },
  task: { label: "Task", plural: "Tasks", addChild: "Subtask", blurb: "Work you plan into a day. The only level that fills the Week view." },
};

export const kindRank = (k: TaskKind): number => KINDS.indexOf(k);

const ALLOWED_PARENTS: Record<TaskKind, TaskKind[]> = {
  initiative: [],
  epic: ["initiative"],
  story: ["epic", "initiative"],
  task: ["story", "epic", "initiative", "task"],
};

/** The kinds an item of `kind` may sit under (the structure is advisory, but not nonsense). */
export const allowedParents = (kind: TaskKind): TaskKind[] => [...ALLOWED_PARENTS[kind]];

/** Can an item of `kind` sit directly under `parent` (null: the top level, always fine)? */
export const canNest = (kind: TaskKind, parent: TaskKind | null): boolean => parent === null || ALLOWED_PARENTS[kind].includes(parent);

/** The kind an item gets when it is put under `parent` and cannot keep its own: one level below it. */
export function childKindOf(parent: TaskKind): TaskKind {
  return parent === "initiative" ? "epic" : parent === "epic" ? "story" : "task";
}

/** The kind to give an item moved under `parent`: its own when that fits, else one level below the parent. */
export const kindUnder = (kind: TaskKind, parent: TaskKind | null): TaskKind => (canNest(kind, parent) ? kind : childKindOf(parent!));

/** What to call the item that "+" adds under `kind` (a story under an epic, ...). null parent: an initiative. */
export const childLabel = (parent: TaskKind | null): string => (parent === null ? KIND_META.initiative.label : KIND_META[parent].addChild);

// ---------------------------------------------------------------------------------------------
// The tree

export interface RNode {
  task: Task;
  children: RNode[];
  depth: number;
  rollup?: Rollup;
}

const bySiblingOrder = (a: Task, b: Task) => a.outline_position - b.outline_position || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id);

/**
 * The outline's forest: an item is a root when its parent is not among the items. Children are in
 * their saved order. A parent loop (corrupt data) leaves its members out instead of looping forever.
 */
export function buildTree(tasks: Task[], rollups: Record<string, Rollup> = {}): RNode[] {
  const ids = new Set(tasks.map((t) => t.id));
  const kids = new Map<string, Task[]>();
  const roots: Task[] = [];
  for (const t of tasks) {
    if (t.parent_id && ids.has(t.parent_id) && t.parent_id !== t.id) kids.set(t.parent_id, [...(kids.get(t.parent_id) ?? []), t]);
    else roots.push(t);
  }
  const make = (t: Task, depth: number, seen: Set<string>): RNode => {
    seen.add(t.id);
    const children = (kids.get(t.id) ?? []).filter((c) => !seen.has(c.id)).sort(bySiblingOrder).map((c) => make(c, depth + 1, seen));
    return { task: t, children, depth, rollup: rollups[t.id] };
  };
  return roots.sort(bySiblingOrder).map((t) => make(t, 0, new Set()));
}

export function walk(nodes: RNode[], visit: (n: RNode, parent: RNode | null) => void, parent: RNode | null = null): void {
  for (const n of nodes) {
    visit(n, parent);
    walk(n.children, visit, n);
  }
}

export function indexTree(roots: RNode[]): { byId: Map<string, RNode>; parentOf: Map<string, RNode | null> } {
  const byId = new Map<string, RNode>();
  const parentOf = new Map<string, RNode | null>();
  walk(roots, (n, p) => (byId.set(n.task.id, n), parentOf.set(n.task.id, p)));
  return { byId, parentOf };
}

/** Is `maybe` the item itself or somewhere below it? (A drop there would make a loop.) */
export function isWithin(root: RNode, maybeId: string): boolean {
  if (root.task.id === maybeId) return true;
  return root.children.some((c) => isWithin(c, maybeId));
}

// ---------------------------------------------------------------------------------------------
// Expanding

/** "Expand to level": 1 shows initiatives only, 2 their epics, 3 down to stories, 5 everything. */
export type ExpandLevel = 1 | 2 | 3 | 5;
export const EXPAND_LEVELS: { level: ExpandLevel; label: string }[] = [
  { level: 1, label: "Initiatives" },
  { level: 2, label: "Epics" },
  { level: 3, label: "Stories" },
  { level: 5, label: "All" },
];

export interface Expansion {
  level: ExpandLevel;
  /** Rows opened or closed by hand since the level was chosen: they win over the level. */
  toggled: Record<string, boolean>;
}

/** Is this row open? By hand when toggled, else because its children's level is within the chosen one. */
export function isExpanded(task: Task, e: Expansion): boolean {
  const own = e.toggled[task.id];
  if (own !== undefined) return own;
  return kindRank(task.kind) + 1 < e.level;
}

// ---------------------------------------------------------------------------------------------
// Filters

export interface RoadmapFilters {
  /** The levels shown; a level left out is skipped and what is under it moves up. */
  kinds: TaskKind[];
  hideDone: boolean;
  /** Only items that still have open work below them (or are open themselves). */
  onlyOpen: boolean;
  project: string;
  q: string;
}

export const NO_FILTERS: RoadmapFilters = { kinds: [...KINDS], hideDone: false, onlyOpen: false, project: "", q: "" };

export const isFiltered = (f: RoadmapFilters): boolean => f.kinds.length < KINDS.length || f.hideDone || f.onlyOpen || !!f.project || !!f.q.trim();

/** The work below an item is all finished (an item with nothing below: it is itself done). */
export function isFinished(n: RNode): boolean {
  if (n.children.length && n.rollup) return n.rollup.total > 0 && n.rollup.done === n.rollup.total;
  if (n.children.length) return n.children.every(isFinished);
  return n.task.status === "done";
}

function matches(n: RNode, f: RoadmapFilters): boolean {
  const t = n.task;
  const needle = f.q.trim().toLowerCase();
  if (needle && !(t.title.toLowerCase().includes(needle) || t.tags.some((x) => needle.replace(/^#/, "") === x || x.includes(needle.replace(/^#/, ""))))) return false;
  if (f.project && t.project_id !== f.project) return false;
  if (f.hideDone && !n.children.length && t.status === "done") return false;
  if (f.onlyOpen && isFinished(n)) return false;
  return true;
}

const searching = (f: RoadmapFilters) => !!f.q.trim() || !!f.project;

/**
 * Keep an item when it matches, or when something below it does (so a match is never shown without
 * the epic it belongs to). With a search or a project filter only the matches' ancestors stay, a
 * matching container keeps what is under it only when that matches too.
 */
export function applyFilters(roots: RNode[], f: RoadmapFilters): RNode[] {
  const walkKeep = (n: RNode): RNode | null => {
    const kept = n.children.map(walkKeep).filter((c): c is RNode => c !== null);
    const hit = matches(n, f);
    if (searching(f) && hit && !kept.length) {
      // a hit with nothing matching below it: show it with its whole subtree filtered only by the done rules
      const rest = n.children.map((c) => keepDone(c, f)).filter((c): c is RNode => c !== null);
      return { ...n, children: rest };
    }
    if (hit || kept.length) return { ...n, children: kept };
    return null;
  };
  const keepDone = (n: RNode, ff: RoadmapFilters): RNode | null => {
    const kids = n.children.map((c) => keepDone(c, ff)).filter((c): c is RNode => c !== null);
    const ok = !(ff.hideDone && !n.children.length && n.task.status === "done") && !(ff.onlyOpen && isFinished(n));
    return ok ? { ...n, children: kids } : null;
  };
  return roots.map(walkKeep).filter((n): n is RNode => n !== null);
}

// ---------------------------------------------------------------------------------------------
// Flattening

export interface FlatRow {
  node: RNode;
  /** How far in the row is drawn (hidden levels do not take space). */
  depth: number;
  expanded: boolean;
  hasChildren: boolean;
  /** The nearest shown item above it: where an indent would put it. */
  parentId: string | null;
}

export interface FlattenOptions {
  expansion: Expansion;
  kinds: TaskKind[];
  /** Everything open (a search is on: matches are never hidden inside a closed row). */
  openAll: boolean;
}

/** The rows on screen, in order: closed rows hide what is under them, hidden levels are skipped over. */
export function flatten(roots: RNode[], opts: FlattenOptions): FlatRow[] {
  const out: FlatRow[] = [];
  const visit = (n: RNode, depth: number, parentId: string | null) => {
    const shown = opts.kinds.includes(n.task.kind);
    const hasChildren = n.children.length > 0;
    const expanded = opts.openAll || isExpanded(n.task, opts.expansion);
    if (shown) out.push({ node: n, depth, expanded, hasChildren, parentId });
    if (!shown || expanded) for (const c of n.children) visit(c, shown ? depth + 1 : depth, shown ? n.task.id : parentId);
  };
  for (const r of roots) visit(r, 0, null);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Moving: indent, outdent, reorder

export interface MovePlan {
  id: string;
  parent_id: string | null;
  kind: TaskKind;
  /** The place among the new siblings in the outline (never the column `position`). */
  outline_position: number;
}

/**
 * Would the item's own children still fit under it once it is `kind`? The server refuses a change of
 * kind that leaves a child where it cannot sit (an epic holding stories cannot become a story), so a
 * move that needs one is not offered.
 */
export const childrenFit = (node: RNode, kind: TaskKind): boolean => node.children.every((c) => canNest(c.task.kind, kind));

/** Why a plan cannot be done, checked against the item with ALL its children (a filtered view hides some), or null. */
export function planProblem(plan: MovePlan, full: RNode | undefined): string | null {
  const bad = full?.children.find((c) => !canNest(c.task.kind, plan.kind));
  return bad ? `This would make it ${KIND_META[plan.kind].label.toLowerCase()}, but it holds ${KIND_META[bad.task.kind].label.toLowerCase()} “${bad.task.title}”: move that first.` : null;
}

/** A position between two neighbours (either may be missing: the end or the start of the list). */
export function between(before: number | null, after: number | null): number {
  if (before === null && after === null) return 1;
  if (before === null) return after! - 1;
  if (after === null) return before + 1;
  return (before + after) / 2;
}

const siblingsOf = (parent: RNode | null, roots: RNode[]): RNode[] => (parent ? parent.children : roots);

/** The position that puts an item at the end of `parent`'s children (null: the top level). */
export function lastPosition(parent: RNode | null, roots: RNode[], skipId?: string): number {
  const sibs = (parent ? parent.children : roots).filter((s) => s.task.id !== skipId);
  return sibs.length ? Math.max(...sibs.map((s) => s.task.outline_position)) + 1 : 1;
}

/** Tab: become the last child of the sibling above (its kind adjusted when it would not fit). null: nothing above to go under. */
export function indentPlan(id: string, roots: RNode[]): MovePlan | null {
  const { byId, parentOf } = indexTree(roots);
  const node = byId.get(id);
  if (!node) return null;
  const parent = parentOf.get(id) ?? null;
  const sibs = siblingsOf(parent, roots);
  const i = sibs.findIndex((s) => s.task.id === id);
  const above = i > 0 ? sibs[i - 1] : undefined;
  if (!above) return null;
  const kind = kindUnder(node.task.kind, above.task.kind);
  return childrenFit(node, kind) ? { id, parent_id: above.task.id, kind, outline_position: lastPosition(above, roots, id) } : null;
}

/** Shift+Tab: become the sibling right after the parent. null: already at the top level. */
export function outdentPlan(id: string, roots: RNode[]): MovePlan | null {
  const { byId, parentOf } = indexTree(roots);
  const node = byId.get(id);
  const parent = node ? (parentOf.get(id) ?? null) : null;
  if (!node || !parent) return null;
  const grand = parentOf.get(parent.task.id) ?? null;
  const sibs = siblingsOf(grand, roots);
  const at = sibs.findIndex((s) => s.task.id === parent.task.id);
  const next = sibs[at + 1];
  const kind = kindUnder(node.task.kind, grand ? grand.task.kind : null);
  return childrenFit(node, kind) ? { id, parent_id: grand ? grand.task.id : null, kind, outline_position: between(parent.task.outline_position, next ? next.task.outline_position : null) } : null;
}

/** Alt+Up / Alt+Down: swap places with the neighbouring sibling. null: already first or last. */
export function reorderPlan(id: string, roots: RNode[], dir: -1 | 1): MovePlan | null {
  const { byId, parentOf } = indexTree(roots);
  const node = byId.get(id);
  if (!node) return null;
  const parent = parentOf.get(id) ?? null;
  const sibs = siblingsOf(parent, roots);
  const i = sibs.findIndex((s) => s.task.id === id);
  const j = i + dir;
  if (j < 0 || j >= sibs.length) return null;
  const outline_position = dir < 0 ? between(sibs[j - 1]?.task.outline_position ?? null, sibs[j]!.task.outline_position) : between(sibs[j]!.task.outline_position, sibs[j + 1]?.task.outline_position ?? null);
  return { id, parent_id: parent ? parent.task.id : null, kind: node.task.kind, outline_position };
}

export type DropZone = "before" | "inside" | "after";

/**
 * Dropping `id` on `target`: before or after it (a sibling) or inside it (its last child). null when
 * that would put an item inside itself.
 */
export function dropPlan(id: string, targetId: string, zone: DropZone, roots: RNode[]): MovePlan | null {
  const { byId, parentOf } = indexTree(roots);
  const node = byId.get(id);
  const target = byId.get(targetId);
  if (!node || !target || isWithin(node, targetId)) return null;
  if (zone === "inside") {
    const kind = kindUnder(node.task.kind, target.task.kind);
    return childrenFit(node, kind) ? { id, parent_id: targetId, kind, outline_position: lastPosition(target, roots, id) } : null;
  }
  const parent = parentOf.get(targetId) ?? null;
  const sibs = siblingsOf(parent, roots).filter((s) => s.task.id !== id);
  const at = sibs.findIndex((s) => s.task.id === targetId);
  const outline_position = zone === "before" ? between(sibs[at - 1]?.task.outline_position ?? null, target.task.outline_position) : between(target.task.outline_position, sibs[at + 1]?.task.outline_position ?? null);
  const kind = kindUnder(node.task.kind, parent ? parent.task.kind : null);
  return childrenFit(node, kind) ? { id, parent_id: parent ? parent.task.id : null, kind, outline_position } : null;
}

/** Does this plan change anything (so a no-op drop makes no request and no Undo)? */
export const isNoOp = (plan: MovePlan, t: Task): boolean => plan.parent_id === t.parent_id && plan.kind === t.kind && Math.abs(plan.outline_position - t.outline_position) < 1e-9;

/** The fields PATCH needs for a plan (only what changes). */
export function planChanges(plan: MovePlan, t: Task): Partial<Task> {
  const c: Partial<Task> = { outline_position: plan.outline_position };
  if (plan.parent_id !== t.parent_id) c.parent_id = plan.parent_id;
  if (plan.kind !== t.kind) c.kind = plan.kind;
  return c;
}

// ---------------------------------------------------------------------------------------------
// Showing rollups

/** The status a row shows: its own for an item with nothing below, else what the work below says. */
export type DerivedStatus = TaskStatus | "not_started";
export function derivedStatus(t: Task, r?: Rollup): DerivedStatus {
  if (!r || r.total === 0) return t.status;
  if (r.done === r.total) return "done";
  if (r.in_progress > 0 || r.done > 0) return "in_progress";
  if (r.blocked > 0 && r.blocked + r.done === r.total) return "blocked";
  return "not_started";
}

export const DERIVED_LABEL: Record<DerivedStatus, string> = { backlog: "Backlog", planned: "Planned", in_progress: "In progress", blocked: "Blocked", done: "Done", not_started: "Not started" };

/** "3 / 8" for the work below, or "" for an item with nothing below. */
export const doneOfTotal = (r?: Rollup): string => (r && r.total > 0 ? `${r.done} / ${r.total}` : "");

/** A progress string for screen readers ("37% done, 3 of 8, 1 blocked, 2 overdue"). */
export function progressText(r?: Rollup): string {
  if (!r || r.total === 0) return "";
  const parts = [`${r.percent ?? 0}% done`, `${r.done} of ${r.total}`];
  if (r.in_progress) parts.push(`${r.in_progress} in progress`);
  if (r.blocked) parts.push(`${r.blocked} blocked`);
  if (r.overdue) parts.push(`${r.overdue} overdue`);
  return parts.join(", ");
}

/** The nearest epic / story chip text for a trail, e.g. "Checkout › Payments" (what a card shows). */
export function trailChip(trail: { kind: TaskKind; title: string }[] | undefined): { text: string; full: string } | null {
  if (!trail?.length) return null;
  const epic = [...trail].reverse().find((c) => c.kind === "epic");
  const story = [...trail].reverse().find((c) => c.kind === "story");
  const near = [epic, story].filter((c): c is { kind: TaskKind; title: string } => !!c);
  const shown = near.length ? near : [trail[trail.length - 1]!];
  return { text: shown.map((c) => c.title).join(" › "), full: trail.map((c) => `${KIND_META[c.kind].label}: ${c.title}`).join(" › ") };
}
