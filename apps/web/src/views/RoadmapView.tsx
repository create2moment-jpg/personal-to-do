import { type DragEndEvent, type DragMoveEvent, DndContext, DragOverlay, PointerSensor, pointerWithin, useSensor, useSensors } from "@dnd-kit/core";
import { keepPreviousData, useQuery, useQueryClient } from "@tanstack/react-query";
import { Columns3, Plus, Search, Waypoints, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { toast } from "sonner";
import { DropHint, RoadmapRow } from "../components/RoadmapRow";
import { KindBadge } from "../components/RoadmapParts";
import { api } from "../lib/api";
import { errorText } from "../lib/errors";
import { invalidateTasks, queryClient, useProjectLookup, useProjects, useRollups, useToggleDone } from "../lib/queries";
import {
  applyFilters,
  buildTree,
  childKindOf,
  dropPlan,
  EXPAND_LEVELS,
  flatten,
  type FlatRow,
  indentPlan,
  indexTree,
  isFiltered,
  isNoOp,
  KIND_META,
  KINDS,
  type MovePlan,
  outdentPlan,
  planChanges,
  planProblem,
  reorderPlan,
  type RoadmapFilters,
  type RNode,
} from "../lib/roadmap";
import { keptField } from "../lib/keptFields";
import { holdUnload, offerAgain } from "../lib/saveInTurn";
import { COLUMNS, type ColId, clampRem, MIN_COL_REM, useRoadmapPrefs } from "../lib/roadmapPrefs";
import type { Task, TaskKind } from "../lib/types";
import { useUi } from "../lib/ui-store";
import { cx } from "../lib/util";
import "../styles/roadmap.css";
import { tryUndo } from "../lib/tryUndo";

/** Where the inline "add" row is: as the last child of `parentId` (null: the top level). */
interface Composer {
  parentId: string | null;
}

export function RoadmapView() {
  const ui = useUi();
  const qc = useQueryClient();
  const [prefs, setPrefs] = useRoadmapPrefs();
  const [q, setQ] = useState("");
  const [composer, setComposer] = useState<Composer | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [focusId, setFocusId] = useState<string | null>(null);
  const pendingFocus = useRef<string | null>(null);
  const [hint, setHint] = useState<DropHint | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const toggleDone = useToggleDone();

  const { data: tasks = [], isLoading } = useQuery({ queryKey: ["tasks", "roadmap", prefs.loose], queryFn: () => api.roadmap(prefs.loose), placeholderData: keepPreviousData });
  const { data: rollups } = useRollups();
  const { data: projects = [] } = useProjects();
  const projectById = useProjectLookup();

  const roots = useMemo(() => buildTree(tasks, rollups ?? {}), [tasks, rollups]);
  const filters: RoadmapFilters = useMemo(() => ({ kinds: prefs.kinds, hideDone: prefs.hideDone, onlyOpen: prefs.onlyOpen, project: prefs.project, q }), [prefs.kinds, prefs.hideDone, prefs.onlyOpen, prefs.project, q]);
  const filtered = isFiltered(filters);
  const shown = useMemo(() => applyFilters(roots, filters), [roots, filters]);
  const planTree = filtered ? shown : roots;
  const expansion = useMemo(() => ({ level: prefs.level, toggled: prefs.toggled }), [prefs.level, prefs.toggled]);
  const searching = !!q.trim() || !!prefs.project;
  const rows = useMemo(() => flatten(shown, { expansion, kinds: prefs.kinds, openAll: searching }), [shown, expansion, prefs.kinds, searching]);
  const index = useMemo(() => indexTree(roots), [roots]);
  const cols = COLUMNS.filter((c) => !prefs.hiddenCols.includes(c.id)).map((c) => c.id);

  const counts = useMemo(() => {
    const c: Record<TaskKind, number> = { initiative: 0, epic: 0, story: 0, task: 0 };
    for (const t of tasks) c[t.kind] += 1;
    return c;
  }, [tasks]);
  const hasStructure = tasks.some((t) => t.kind !== "task" || tasks.some((x) => x.parent_id === t.id));

  // ---- the column widths, as one CSS variable the header and every row share
  const widthOf = (id: ColId) => prefs.widths[id] ?? COLUMNS.find((c) => c.id === id)!.defaultRem;
  // a column nobody has sized gives way before the item names do; a dragged width is kept as it is
  const track = (c: ColId) => (prefs.widths[c] === undefined ? `minmax(${COLUMNS.find((x) => x.id === c)!.minRem}rem, ${widthOf(c)}rem)` : `${widthOf(c)}rem`);
  const template = `minmax(min(22rem, 85cqw), 1fr) ${cols.map(track).join(" ")}`;

  // ---- composer ----------------------------------------------------------------------------
  const open = (id: string, on = true) => setPrefs({ toggled: { ...prefs.toggled, [id]: on } });
  const startAdd = (parentId: string | null) => {
    if (parentId) open(parentId);
    setComposer({ parentId });
  };

  const create = async (parentId: string | null, title: string) => {
    try {
      const made = await api.createTask(newRow(parentId, title, roots, index));
      invalidateTasks(qc);
      return made;
    } catch (e) {
      toast.error(errorText(e));
      return null;
    }
  };

  // ---- moves, with Undo --------------------------------------------------------------------
  const applyPlan = async (plan: MovePlan, what: string) => {
    const t = index.byId.get(plan.id)?.task;
    if (!t || isNoOp(plan, t)) return;
    const problem = planProblem(plan, index.byId.get(plan.id));
    if (problem) return void toast.error(problem);
    const before = { parent_id: t.parent_id, kind: t.kind, outline_position: t.outline_position };
    try {
      await api.updateTask(plan.id, planChanges(plan, t));
      invalidateTasks(qc);
      if (plan.parent_id) open(plan.parent_id);
      pendingFocus.current = plan.id;
      toast.success(what, {
        description: t.title,
        action: {
          label: "Undo",
          onClick: () => tryUndo(() => api
              .updateTask(plan.id, before)
              .then(() => (invalidateTasks(qc), (pendingFocus.current = plan.id)))),
        },
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const rename = (id: string, title: string | null) => {
    setRenaming(null);
    pendingFocus.current = id;
    if (title === null) return setFocusId(id);
    // kept and sent again when the save fails (keptFields.ts says so)
    const field = keptField("task.title", id, tasks.find((t) => t.id === id)?.title ?? "");
    field.saver.change(title);
    void field.saver.flush();
  };

  const changeKind = async (t: Task, kind: TaskKind) => {
    if (kind === t.kind) return;
    try {
      await api.updateTask(t.id, { kind });
      invalidateTasks(qc);
      toast.success(`Now ${KIND_META[kind].label === "Initiative" ? "an" : KIND_META[kind].label === "Epic" ? "an" : "a"} ${KIND_META[kind].label.toLowerCase()}`, {
        description: t.title,
        action: { label: "Undo", onClick: () => tryUndo(() => api.updateTask(t.id, { kind: t.kind }).then(() => invalidateTasks(qc))) },
      });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  // ---- focus: one row is in the tab order, the arrow keys move between rows -------------------
  const gridRef = useRef<HTMLDivElement>(null);
  const focusRow = useCallback((id: string) => {
    setFocusId(id);
    requestAnimationFrame(() => gridRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`)?.focus());
  }, []);
  useEffect(() => {
    const id = pendingFocus.current;
    if (!id) return;
    const el = gridRef.current?.querySelector<HTMLElement>(`[data-row-id="${CSS.escape(id)}"]`);
    if (el) {
      pendingFocus.current = null;
      el.focus();
    }
  });
  const tabId = focusId && rows.some((r) => r.node.task.id === focusId) ? focusId : rows[0]?.node.task.id;

  const onRowKey = (e: ReactKeyboardEvent<HTMLDivElement>, row: FlatRow) => {
    if (e.target !== e.currentTarget) return; // typing in a field of the row is not a row command
    const t = row.node.task;
    const i = rows.indexOf(row);
    const go = (j: number) => rows[j] && (e.preventDefault(), focusRow(rows[j]!.node.task.id));
    const mod = e.metaKey || e.ctrlKey;
    if (mod) return;
    if (e.altKey && (e.key === "ArrowUp" || e.key === "ArrowDown")) {
      const plan = reorderPlan(t.id, planTree, e.key === "ArrowUp" ? -1 : 1);
      if (plan) (e.preventDefault(), void applyPlan(plan, "Moved"));
      return;
    }
    if (e.altKey) return;
    switch (e.key) {
      case "ArrowDown":
        return go(i + 1);
      case "ArrowUp":
        return go(i - 1);
      case "Home":
        return go(0);
      case "End":
        return go(rows.length - 1);
      case "ArrowRight":
        if (row.hasChildren && !row.expanded) (e.preventDefault(), open(t.id));
        else if (row.hasChildren) go(i + 1);
        return;
      case "ArrowLeft":
        if (row.hasChildren && row.expanded) (e.preventDefault(), open(t.id, false));
        else if (row.parentId) (e.preventDefault(), focusRow(row.parentId));
        return;
      case "Enter":
        e.preventDefault();
        return ui.openTask(t.id);
      case "F2":
        e.preventDefault();
        return setRenaming(t.id);
      case "Tab": {
        const plan = e.shiftKey ? outdentPlan(t.id, planTree) : indentPlan(t.id, planTree);
        if (plan) (e.preventDefault(), void applyPlan(plan, e.shiftKey ? "Moved out" : "Moved in"));
        return; // nothing to indent under: Tab moves on as usual
      }
      case "x":
      case "X":
        if (!row.hasChildren) (e.preventDefault(), toggleDone(t));
        return;
      case "+":
      case "n":
      case "N":
        e.preventDefault();
        return startAdd(t.id);
      default:
    }
  };

  // ---- drag and drop --------------------------------------------------------------------------
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }));
  const zoneOf = (e: DragMoveEvent): DropHint | null => {
    const over = e.over;
    if (!over || String(over.id) === String(e.active.id)) return null;
    const start = e.activatorEvent as PointerEvent;
    const y = start.clientY + e.delta.y;
    const rel = (y - over.rect.top) / Math.max(1, over.rect.height);
    const zone = rel < 0.28 ? "before" : rel > 0.72 ? "after" : "inside";
    return { id: String(over.id), zone, ok: (() => { const p = dropPlan(String(e.active.id), String(over.id), zone, planTree); return p !== null && planProblem(p, index.byId.get(p.id)) === null; })() };
  };
  const onDragEnd = (e: DragEndEvent) => {
    const h = hint;
    setHint(null);
    setDragId(null);
    if (!h || !h.ok || !e.over) return;
    const plan = dropPlan(String(e.active.id), h.id, h.zone, planTree);
    if (plan) void applyPlan(plan, h.zone === "inside" ? "Filed under" : "Moved");
  };

  // ---- the page -----------------------------------------------------------------------------
  const setKind = (k: TaskKind) => {
    const on = prefs.kinds.includes(k);
    const next = KINDS.filter((x) => (x === k ? !on : prefs.kinds.includes(x)));
    if (next.length) setPrefs({ kinds: next });
  };
  const clearFilters = () => (setQ(""), setPrefs({ kinds: [...KINDS], hideDone: false, onlyOpen: false, project: "" }));
  const dragTask = dragId ? index.byId.get(dragId)?.task : undefined;

  const loose = prefs.loose;
  const leave = async (current: { title: string; made: Promise<Task | null> } | null, steps: Step[], parentId: string | null, last: Made) => {
    const release = holdUnload();
    const made = current ? await current.made : null;
    release();
    if (current && !made) {
      const all: Step[] = [{ key: "add", title: current.title }, ...steps];
      return offerAgain(all.flatMap((q) => (q.key === "add" ? [q.title] : [])), () => void finishAdding(all, parentId, last, loose));
    }
    await finishAdding(steps, parentId, made ? { parentId, id: made.id } : last, loose);
  };
  const composerRow = (parentId: string | null, depth: number) => <ComposerRow leave={leave} key="composer" depth={depth} parentId={parentId} roots={roots} index={index} onCreate={create} onMove={(id) => setComposer({ parentId: id })} onClose={() => setComposer(null)} cols={cols.length} />;

  // The composer sits after the last visible descendant of its parent
  const body: JSX.Element[] = [];
  let composerDepth = 0;
  if (composer && composer.parentId) {
    const at = rows.findIndex((r) => r.node.task.id === composer.parentId);
    composerDepth = at >= 0 ? rows[at]!.depth + 1 : 0;
  }
  rows.forEach((r, i) => {
    body.push(
      <RoadmapRow
        key={r.node.task.id}
        row={r}
        cols={cols}
        project={r.node.task.project_id ? projectById.get(r.node.task.project_id) : undefined}
        parentKind={r.node.task.parent_id ? (index.byId.get(r.node.task.parent_id)?.task.kind ?? null) : null}
        tabbable={r.node.task.id === tabId}
        renaming={renaming === r.node.task.id}
        hint={hint}
        dragging={dragId === r.node.task.id}
        onFocusRow={setFocusId}
        onToggle={(id) => open(id, !rows.find((x) => x.node.task.id === id)?.expanded)}
        onOpen={ui.openTask}
        onAdd={startAdd}
        onStartRename={setRenaming}
        onRename={rename}
        onToggleDone={toggleDone}
        onKind={changeKind}
        onKeyDown={onRowKey}
      />,
    );
    // after the row that closes the composer's parent block
    if (composer && composer.parentId) {
      const next = rows[i + 1];
      const inside = (x: FlatRow | undefined) => !!x && isDescendantRow(x, composer.parentId!, index);
      if ((r.node.task.id === composer.parentId || inside(r)) && !inside(next)) body.push(composerRow(composer.parentId, composerDepth));
    }
  });
  if (composer && composer.parentId && !rows.some((r) => r.node.task.id === composer.parentId)) body.push(composerRow(null, 0));
  if (composer && composer.parentId === null) body.push(composerRow(null, 0));

  if (isLoading) return <div className="page roadmap-page faint">Loading…</div>;

  return (
    <div className="page roadmap-page">
      <header className="page-head rm-head">
        <div>
          <h1 className="page-title">Roadmap</h1>
          <div className="page-sub" data-testid="roadmap-counts">
            {hasStructure
              ? KINDS.filter((k) => counts[k] > 0)
                  .map((k) => `${counts[k]} ${counts[k] === 1 ? KIND_META[k].label.toLowerCase() : KIND_META[k].plural.toLowerCase()}`)
                  .join(" · ")
              : "Initiative › Epic › Story › Task: the big picture above your week."}
          </div>
        </div>
        <div className="rm-head-actions">
          <div className="rm-levels" role="group" aria-label="Expand to level">
            <span className="rm-levels-label">Expand to</span>
            {EXPAND_LEVELS.map((l) => (
              <button key={l.level} type="button" aria-pressed={prefs.level === l.level && Object.keys(prefs.toggled).length === 0} className="rm-seg" onClick={() => setPrefs({ level: l.level, toggled: {} })}>
                {l.label}
              </button>
            ))}
          </div>
          <ColumnsMenu hidden={prefs.hiddenCols} onChange={(hiddenCols) => setPrefs({ hiddenCols })} />
          <button type="button" className="btn primary" onClick={() => startAdd(null)}>
            <Plus /> Initiative
          </button>
        </div>
      </header>

      {!hasStructure && !isLoading && !composer ? (
        <RoadmapEmpty onCreate={() => startAdd(null)} />
      ) : (
        <>
          <div className="rm-toolbar" role="search">
            <div className="search-input">
              <Search aria-hidden />
              <input className="input" placeholder="Search the roadmap" aria-label="Search the roadmap" value={q} onChange={(e) => setQ(e.target.value)} />
            </div>
            <div className="rm-kinds" role="group" aria-label="Levels shown">
              {KINDS.map((k) => (
                <button key={k} type="button" className={cx("rm-kind-chip", `k-${k}`)} aria-pressed={prefs.kinds.includes(k)} onClick={() => setKind(k)}>
                  <KindBadge kind={k} iconOnly /> {KIND_META[k].plural}
                </button>
              ))}
            </div>
            <select className="select rm-project-filter" aria-label="Project" value={prefs.project} onChange={(e) => setPrefs({ project: e.target.value })}>
              <option value="">All projects</option>
              {projects.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.emoji ? `${p.emoji} ` : ""}
                  {p.name}
                </option>
              ))}
            </select>
            <label className="rm-check">
              <input type="checkbox" checked={prefs.hideDone} onChange={(e) => setPrefs({ hideDone: e.target.checked })} /> Hide done
            </label>
            <label className="rm-check">
              <input type="checkbox" aria-label="Only items with open work" checked={prefs.onlyOpen} onChange={(e) => setPrefs({ onlyOpen: e.target.checked })} /> Only open work
            </label>
            <label className="rm-check" title="Also list open tasks that sit under no epic or story, so you can drag them into one">
              <input type="checkbox" checked={prefs.loose} onChange={(e) => setPrefs({ loose: e.target.checked })} /> Unfiled tasks
            </label>
            {(filtered || prefs.loose) && (
              <button type="button" className="btn sm ghost" onClick={() => (clearFilters(), setPrefs({ loose: false }))}>
                <X /> Clear
              </button>
            )}
          </div>

          <DndContext
            sensors={sensors}
            collisionDetection={pointerWithin}
            onDragStart={(e) => setDragId(String(e.active.id))}
            onDragMove={(e) => setHint(zoneOf(e))}
            onDragOver={(e) => setHint(zoneOf(e as unknown as DragMoveEvent))}
            onDragEnd={onDragEnd}
            onDragCancel={() => (setHint(null), setDragId(null))}
          >
            <div className="rm-grid card" ref={gridRef} role="treegrid" aria-label="Roadmap" aria-rowcount={rows.length} style={{ "--rm-cols": template } as React.CSSProperties}>
              <div className="rm-header" role="row">
                <div role="columnheader" className="rm-hcell">
                  Item
                  <span className="rm-keys faint"> · Tab indent · Shift+Tab outdent · Alt+↑↓ reorder · F2 rename</span>
                </div>
                {cols.map((c) => (
                  <HeaderCell key={c} col={c} rem={widthOf(c)} onResize={(rem) => setPrefs({ widths: { ...prefs.widths, [c]: clampRem(rem, widthOf(c)) } })} />
                ))}
              </div>
              {body}
              {!rows.length && !composer && (
                <div className="rm-none faint" role="status">
                  {filtered ? "Nothing matches these filters." : "Nothing here yet."}
                </div>
              )}
              {!composer && (
                <button type="button" className="rm-add-root" onClick={() => startAdd(null)}>
                  <Plus aria-hidden /> Add an initiative
                </button>
              )}
            </div>
            <DragOverlay dropAnimation={null}>{dragTask ? <div className="rm-overlay"><KindBadge kind={dragTask.kind} iconOnly /> {dragTask.title}</div> : null}</DragOverlay>
          </DndContext>
        </>
      )}
    </div>
  );
}

/** Is `row` the item `ancestorId` or somewhere below it, in the order they are listed? */
function isDescendantRow(row: FlatRow, ancestorId: string, index: ReturnType<typeof indexTree>): boolean {
  let cur: RNode | null | undefined = index.byId.get(row.node.task.id);
  while (cur) {
    if (cur.task.id === ancestorId) return true;
    cur = index.parentOf.get(cur.task.id);
  }
  return false;
}

type Step = { key: "add"; title: string } | { key: "in" | "out" | "close" };
type Made = { parentId: string | null; id: string } | null;

/** A new row as the last child of `parentId` (null: a new initiative). */
function newRow(parentId: string | null, title: string, roots: RNode[], index: ReturnType<typeof indexTree>) {
  const parent = parentId ? index.byId.get(parentId) : null;
  const kind: TaskKind = parent ? childKindOf(parent.task.kind) : "initiative";
  const sibs = parent ? parent.children : roots;
  const outline_position = sibs.length ? Math.max(...sibs.map((s) => s.task.outline_position)) + 1 : 1;
  return { title, kind, ...(parentId ? { parent_id: parentId } : {}), ...(parent?.task.project_id ? { project_id: parent.task.project_id } : {}), outline_position };
}

/** The keys still waiting when the Roadmap is left happen here, on the outline as the server has it. */
async function finishAdding(steps: Step[], parentId: string | null, last: Made, loose: boolean) {
  const release = holdUnload();
  let i = 0;
  try {
    for (; i < steps.length; i++) {
      const step = steps[i]!;
      if (step.key === "close") continue;
      const roots = buildTree(await api.roadmap(loose), {});
      const index = indexTree(roots);
      const parent = parentId ? index.byId.get(parentId) : null;
      if (step.key === "in") {
        const above = last && last.parentId === parentId ? last.id : (parent ? parent.children : roots).at(-1)?.task.id;
        parentId = above ?? parentId;
      } else if (step.key === "out") {
        parentId = (parent && index.parentOf.get(parent.task.id)?.task.id) ?? null;
      } else if (step.key === "add") {
        const made = await api.createTask(newRow(parentId, step.title, roots, index));
        last = { parentId, id: made.id };
        invalidateTasks(queryClient);
      }
    }
  } catch (e) {
    toast.error(errorText(e));
    const rest = steps.slice(i);
    offerAgain(rest.flatMap((s) => (s.key === "add" ? [s.title] : [])), () => void finishAdding(rest, parentId, last, loose));
  } finally {
    release();
  }
}

function ComposerRow({ depth, parentId, roots, index, onCreate, onMove, onClose, cols, leave }: { leave: (current: { title: string; made: Promise<Task | null> } | null, steps: Step[], parentId: string | null, last: Made) => Promise<void>; depth: number; parentId: string | null; roots: RNode[]; index: ReturnType<typeof indexTree>; onCreate: (parentId: string | null, title: string) => Promise<Task | null>; onMove: (parentId: string | null) => void; onClose: () => void; cols: number }) {
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  // Keys pressed before the row before them is saved and listed wait here and then happen in order, so typing fast
  // on a slow machine loses nothing: Enter (with its title), Tab, Shift+Tab, Esc.
  const [queue, setQueue] = useState<Step[]>([]);
  const ref = useRef<HTMLInputElement>(null);
  const last = useRef<{ parentId: string | null; id: string } | null>(null); // the row just made, before the list has refetched
  const inflight = useRef<{ title: string; made: Promise<Task | null> } | null>(null);
  const mounted = useRef(true);
  const unlisted = useRef<string | null>(null); // that row, until the refetched list has it
  if (unlisted.current && index.byId.has(unlisted.current)) unlisted.current = null;
  const ready = !busy && !unlisted.current && (!parentId || index.byId.has(parentId));
  useEffect(() => ref.current?.focus({ preventScroll: false }), [parentId]);
  const parent = parentId ? index.byId.get(parentId) : null;
  const kind: TaskKind = parent ? childKindOf(parent.task.kind) : "initiative";
  const above = parent ? parent.children.at(-1) : roots.at(-1); // the row a Tab would file this under
  const aboveId = last.current && last.current.parentId === parentId ? last.current.id : above?.task.id;
  const grand = parent ? (index.parentOf.get(parent.task.id) ?? null) : null;

  const create = async (title: string) => {
    setBusy(true);
    const saving = onCreate(parentId, title);
    inflight.current = { title, made: saving };
    const made = await saving;
    if (!mounted.current) return; // the page was left: onLeave has taken over
    inflight.current = null;
    if (made) {
      last.current = { parentId, id: made.id };
      unlisted.current = made.id;
    } else {
      // not saved: every title typed since goes back into the box, and the waiting moves are dropped
      setText((t) => [title, ...waiting.current.flatMap((q) => (q.key === "add" ? [q.title] : [])), t].filter(Boolean).join(" "));
      waiting.current = [];
      setQueue([]);
    }
    setBusy(false);
    requestAnimationFrame(() => ref.current?.focus());
  };
  const run = (step: Step) => {
    if (step.key === "add") void create(step.title);
    else if (step.key === "close") onClose();
    else if (step.key === "in") aboveId && onMove(aboveId); // one level in: under the row above
    else if (parent) onMove(grand ? grand.task.id : null); // one level out
  };
  // the newest queue, also for a create that fails after more keys were pressed
  const waiting = useRef<Step[]>([]);
  waiting.current = queue;
  useEffect(() => {
    if (!ready || !queue.length) return;
    setQueue((q) => q.slice(1));
    run(queue[0]!);
  }, [ready, queue]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving the page with rows on their way: they are still saved, from outside the page (finishAdding).
  const parentNow = useRef(parentId);
  parentNow.current = parentId;
  const hasRows = busy || queue.some((q) => q.key === "add");
  useEffect(() => (hasRows ? holdUnload() : undefined), [hasRows]);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      const current = inflight.current;
      if (current || waiting.current.some((q) => q.key === "add")) void leave(current, waiting.current, parentNow.current, last.current);
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const early = !ready || queue.length > 0;
  const press = (step: Step) => (early ? setQueue((q) => [...q, step]) : run(step));
  const submit = () => {
    const title = text.trim();
    if (!title) return press({ key: "close" });
    setText(""); // cleared at once, so what is typed next is never wiped by the save finishing
    press({ key: "add", title });
  };
  return (
    <div className="rm-row rm-composer" role="row" data-testid="roadmap-composer" style={{ "--rm-depth": depth } as React.CSSProperties}>
      <div role="gridcell" className="rm-cell rm-title" style={{ paddingLeft: `calc(${depth} * var(--rm-indent) + 0.35rem)` }}>
        <span className="rm-twisty none" aria-hidden />
        <KindBadge kind={kind} />
        <input
          ref={ref}
          className="rm-rename"
          aria-label={`New ${KIND_META[kind].label.toLowerCase()}${parent ? ` under ${parent.task.title}` : ""}`}
          placeholder={`${KIND_META[kind].label} title — Enter adds another`}
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === "Enter" && !e.nativeEvent.isComposing) (e.preventDefault(), submit());
            else if (e.key === "Escape") (e.preventDefault(), press({ key: "close" }));
            else if (e.key === "Tab" && (early || (e.shiftKey ? parent : aboveId))) (e.preventDefault(), press({ key: e.shiftKey ? "out" : "in" }));
          }}
        />
        <button type="button" className="btn sm ghost" onClick={() => press({ key: "close" })}>
          Done
        </button>
      </div>
      <div className="rm-composer-hint faint" style={{ gridColumn: `2 / span ${Math.max(1, cols)}` }}>
        <kbd className="kbd">Enter</kbd> adds another · <kbd className="kbd">Tab</kbd> indent · <kbd className="kbd">Shift</kbd>+<kbd className="kbd">Tab</kbd> outdent · <kbd className="kbd">Esc</kbd> done
      </div>
    </div>
  );
}

function HeaderCell({ col, rem, onResize }: { col: ColId; rem: number; onResize: (rem: number) => void }) {
  const meta = COLUMNS.find((c) => c.id === col)!;
  const start = useRef<{ x: number; rem: number; px: number } | null>(null);
  const onDown = (e: React.PointerEvent<HTMLSpanElement>) => {
    const px = parseFloat(getComputedStyle(document.documentElement).fontSize) || 14;
    start.current = { x: e.clientX, rem, px };
    e.currentTarget.setPointerCapture(e.pointerId);
    e.preventDefault();
  };
  const onMove = (e: React.PointerEvent<HTMLSpanElement>) => {
    const s = start.current;
    if (s) onResize(s.rem + (e.clientX - s.x) / s.px);
  };
  return (
    <div role="columnheader" className="rm-hcell" data-col={col}>
      {meta.label}
      <span
        className="rm-resize"
        role="separator"
        aria-orientation="vertical"
        aria-label={`Resize ${meta.label}`}
        aria-valuenow={Math.round(rem * 10) / 10}
        aria-valuemin={MIN_COL_REM}
        tabIndex={0}
        title="Drag to resize; double-click to reset"
        onPointerDown={onDown}
        onPointerMove={onMove}
        onPointerUp={() => (start.current = null)}
        onDoubleClick={() => onResize(meta.defaultRem)}
        onKeyDown={(e) => {
          if (e.key === "ArrowRight") (e.preventDefault(), onResize(rem + 0.5));
          if (e.key === "ArrowLeft") (e.preventDefault(), onResize(rem - 0.5));
        }}
      />
    </div>
  );
}

function ColumnsMenu({ hidden, onChange }: { hidden: ColId[]; onChange: (h: ColId[]) => void }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !ref.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => (document.removeEventListener("pointerdown", away), document.removeEventListener("keydown", esc));
  }, [open]);
  return (
    <div className="rm-columns" ref={ref}>
      <button type="button" className="btn" aria-haspopup="true" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
        <Columns3 /> Columns
      </button>
      {open && (
        <div className="rm-popover card" role="group" aria-label="Columns">
          {COLUMNS.map((c) => (
            <label key={c.id} className="rm-check">
              <input type="checkbox" checked={!hidden.includes(c.id)} onChange={(e) => onChange(e.target.checked ? hidden.filter((h) => h !== c.id) : [...hidden, c.id])} /> {c.label}
            </label>
          ))}
        </div>
      )}
    </div>
  );
}

function RoadmapEmpty({ onCreate }: { onCreate: () => void }) {
  return (
    <section className="rm-empty card" aria-label="Start a roadmap">
      <Waypoints className="rm-empty-icon" aria-hidden />
      <h2>Plan above the week</h2>
      <p className="muted">The Roadmap nests your work in four levels. Use as many as you need: the structure is a guide, not a rule.</p>
      <ol className="rm-levels-list">
        {KINDS.map((k) => (
          <li key={k}>
            <KindBadge kind={k} />
            <span className="muted">{KIND_META[k].blurb}</span>
          </li>
        ))}
      </ol>
      <div className="rm-empty-actions">
        <button type="button" className="btn primary" onClick={onCreate}>
          <Plus /> Create an initiative
        </button>
        <span className="faint">or open any task and set its level, then pick a parent.</span>
      </div>
    </section>
  );
}

