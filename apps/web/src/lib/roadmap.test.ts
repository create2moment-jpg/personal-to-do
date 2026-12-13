import { describe, expect, it } from "vitest";
import { applyFilters, buildTree, canNest, childrenFit, childKindOf, derivedStatus, dropPlan, flatten, indentPlan, isExpanded, isFinished, kindUnder, NO_FILTERS, outdentPlan, planChanges, planProblem, progressText, reorderPlan, trailChip, type Expansion } from "./roadmap";
import type { Rollup, Task, TaskKind } from "./types";

let n = 0;
function t(title: string, kind: TaskKind, parent: string | null, extra: Partial<Task> = {}): Task {
  n += 1;
  return {
    id: title.toLowerCase().replace(/\s+/g, "-"),
    title,
    kind,
    parent_id: parent,
    parent_kind: null,
    status: "backlog",
    position: 1000 - n, // the columns' order: deliberately the reverse, the outline must not use it
    outline_position: n,
    created_at: `2026-01-01T00:00:${String(n).padStart(2, "0")}Z`,
    tags: [],
    project_id: null,
    ...extra,
  } as unknown as Task;
}
const rollup = (o: Partial<Rollup>): Rollup => ({ total: 0, done: 0, in_progress: 0, blocked: 0, open: 0, estimate_minutes: 0, done_minutes: 0, percent: null, earliest: null, latest: null, overdue: 0, children: 0, descendants: 0, ...o });

const items = () => [
  t("Ship", "initiative", null),
  t("Quality", "epic", "ship"),
  t("Prod", "epic", "ship"),
  t("Bench", "story", "quality"),
  t("Infra", "story", "prod"),
  t("Run evals", "task", "bench", { status: "done" }),
  t("Write up", "task", "bench"),
  t("Step", "task", "write-up"),
  t("Loose", "task", null),
];
const names = (rows: { node: { task: Task } }[]) => rows.map((r) => r.node.task.title);
const all: Expansion = { level: 5, toggled: {} };

describe("kind rules (the same as the server)", () => {
  it("allows the advisory levels and rejects the senseless ones", () => {
    expect(canNest("epic", "initiative")).toBe(true);
    expect(canNest("story", "initiative")).toBe(true);
    expect(canNest("task", "task")).toBe(true);
    expect(canNest("initiative", "task")).toBe(false);
    expect(canNest("epic", "story")).toBe(false);
    expect(canNest("story", "task")).toBe(false);
    expect(canNest("initiative", null)).toBe(true);
  });
  it("gives an item the kind that fits under a parent", () => {
    expect(kindUnder("story", "epic")).toBe("story");
    expect(kindUnder("story", "story")).toBe("task");
    expect(kindUnder("epic", "epic")).toBe("story");
    expect(kindUnder("initiative", "initiative")).toBe("epic");
    expect(childKindOf("task")).toBe("task");
  });
});

describe("buildTree and flatten", () => {
  it("builds the forest in saved order and survives a loop", () => {
    const roots = buildTree(items());
    expect(roots.map((r) => r.task.title)).toEqual(["Ship", "Loose"]);
    expect(roots[0]!.children.map((c) => c.task.title)).toEqual(["Quality", "Prod"]);
    const loop = [t("A", "task", "b"), t("B", "task", "a")];
    expect(buildTree(loop)).toEqual([]);
    expect(buildTree([t("Self", "task", "self")]).map((r) => r.task.title)).toEqual(["Self"]);
  });

  it("expands to a level and lets rows be opened or closed by hand", () => {
    const roots = buildTree(items());
    const rows = (e: Expansion) => names(flatten(roots, { expansion: e, kinds: ["initiative", "epic", "story", "task"], openAll: false }));
    expect(rows({ level: 1, toggled: {} })).toEqual(["Ship", "Loose"]);
    expect(rows({ level: 2, toggled: {} })).toEqual(["Ship", "Quality", "Prod", "Loose"]);
    expect(rows({ level: 3, toggled: {} })).toEqual(["Ship", "Quality", "Bench", "Prod", "Infra", "Loose"]);
    expect(rows(all)).toEqual(["Ship", "Quality", "Bench", "Run evals", "Write up", "Step", "Prod", "Infra", "Loose"]);
    expect(rows({ level: 1, toggled: { ship: true } })).toEqual(["Ship", "Quality", "Prod", "Loose"]);
    expect(rows({ level: 5, toggled: { quality: false } })).toEqual(["Ship", "Quality", "Prod", "Infra", "Loose"]);
    expect(isExpanded(items()[1]!, { level: 3, toggled: {} })).toBe(true);
    expect(isExpanded(items()[3]!, { level: 3, toggled: {} })).toBe(false);
  });

  it("skips a hidden level and draws what is under it one step up", () => {
    const roots = buildTree(items());
    const rows = flatten(roots, { expansion: all, kinds: ["initiative", "story", "task"], openAll: false });
    expect(names(rows)).toEqual(["Ship", "Bench", "Run evals", "Write up", "Step", "Infra", "Loose"]);
    expect(rows[1]!.depth).toBe(1);
    expect(rows[1]!.parentId).toBe("ship");
  });
});

describe("filters", () => {
  const roots = () => buildTree(items());
  const rows = (f: Partial<typeof NO_FILTERS>, roll: Record<string, Rollup> = {}) => names(flatten(applyFilters(buildTree(items(), roll), { ...NO_FILTERS, ...f }), { expansion: all, kinds: f.kinds ?? NO_FILTERS.kinds, openAll: true }));
  it("hides finished tasks", () => {
    expect(rows({ hideDone: true })).not.toContain("Run evals");
    expect(rows({ hideDone: true })).toContain("Bench");
  });
  it("keeps a match inside the epic it belongs to", () => {
    expect(rows({ q: "step" })).toEqual(["Ship", "Quality", "Bench", "Write up", "Step"]);
    expect(rows({ q: "infra" })).toEqual(["Ship", "Prod", "Infra"]);
    expect(rows({ q: "nothing like it" })).toEqual([]);
  });
  it("filters by project", () => {
    const withProject = items().map((x) => (x.title === "Infra" ? { ...x, project_id: "p1" } : x));
    const got = names(flatten(applyFilters(buildTree(withProject), { ...NO_FILTERS, project: "p1" }), { expansion: all, kinds: NO_FILTERS.kinds, openAll: true }));
    expect(got).toEqual(["Ship", "Prod", "Infra"]);
  });
  it("only open work drops what is entirely done", () => {
    const roll = { bench: rollup({ total: 2, done: 2 }), quality: rollup({ total: 2, done: 2 }), ship: rollup({ total: 3, done: 2 }) };
    const finishedBench = items().map((x) => (x.id === "write-up" || x.id === "step" ? { ...x, status: "done" as const } : x));
    const got = names(flatten(applyFilters(buildTree(finishedBench, roll), { ...NO_FILTERS, onlyOpen: true }), { expansion: all, kinds: NO_FILTERS.kinds, openAll: true }));
    expect(got).toContain("Ship");
    expect(got).not.toContain("Quality");
    expect(got).not.toContain("Bench");
    expect(isFinished(roots()[0]!)).toBe(false);
  });
});

describe("indent, outdent, reorder and drop", () => {
  const roots = () => buildTree(items());
  it("indent files an item under the one above and fixes its kind", () => {
    const emptyEpic = [t("Ship", "initiative", null), t("Quality", "epic", "ship"), t("Prod", "epic", "ship")];
    expect(indentPlan("prod", buildTree(emptyEpic))).toMatchObject({ id: "prod", parent_id: "quality", kind: "story" }); // epic under epic: a story
    expect(indentPlan("prod", roots())).toBeNull(); // ...but not when its own story would then sit under a story
    expect(indentPlan("quality", roots())).toBeNull(); // first child: nothing above
    expect(indentPlan("write-up", roots())).toMatchObject({ parent_id: "run-evals", kind: "task" });
    expect(indentPlan("loose", roots())).toMatchObject({ parent_id: "ship", kind: "task" });
    expect(indentPlan("infra", roots())).toBeNull();
  });
  it("outdent makes it a sibling right after its parent", () => {
    const p = outdentPlan("bench", roots())!;
    expect(p.parent_id).toBe("ship");
    expect(p.kind).toBe("story"); // a story may sit directly under an initiative, so it stays one
  });
  it("outdent from the top level does nothing", () => {
    expect(outdentPlan("ship", roots())).toBeNull();
  });
  it("outdent puts the item between its old parent and the next sibling", () => {
    const r = roots();
    const p = outdentPlan("quality", r)!;
    expect(p.parent_id).toBeNull();
    const ship = r[0]!.task.outline_position;
    const loose = r[1]!.task.outline_position;
    expect(p.outline_position).toBeGreaterThan(ship);
    expect(p.outline_position).toBeLessThan(loose);
    expect(p.kind).toBe("epic"); // an epic may stay at the top level (advisory)
  });
  it("reorders among siblings", () => {
    const r = roots();
    const down = reorderPlan("quality", r, 1)!;
    expect(down.outline_position).toBeGreaterThan(r[0]!.children[1]!.task.outline_position);
    expect(reorderPlan("quality", r, -1)).toBeNull();
    expect(reorderPlan("prod", r, 1)).toBeNull();
    const up = reorderPlan("prod", r, -1)!;
    expect(up.outline_position).toBeLessThan(r[0]!.children[0]!.task.outline_position);
  });
  it("drops inside, before and after, never into itself", () => {
    const r = roots();
    expect(dropPlan("ship", "bench", "inside", r)).toBeNull();
    expect(dropPlan("ship", "ship", "after", r)).toBeNull();
    expect(dropPlan("loose", "infra", "inside", r)).toMatchObject({ parent_id: "infra", kind: "task" });
    expect(dropPlan("loose", "quality", "inside", r)).toMatchObject({ parent_id: "quality", kind: "task" });
    expect(dropPlan("infra", "quality", "inside", r)).toMatchObject({ parent_id: "quality", kind: "story" });
    const before = dropPlan("infra", "bench", "before", r)!;
    expect(before.parent_id).toBe("quality");
    expect(before.outline_position).toBeLessThan(r[0]!.children[0]!.children[0]!.task.outline_position);
    const after = dropPlan("infra", "quality", "after", r)!;
    expect(after.parent_id).toBe("ship");
    expect(after.kind).toBe("story"); // fits under an initiative: kept
  });
  it("never offers a move the server would refuse: the children must fit the new kind", () => {
    const r = roots();
    // an epic holding a story cannot be filed in a story (it would become a task under which a story cannot sit)
    expect(dropPlan("quality", "infra", "inside", r)).toBeNull();
    // an initiative holding epics cannot become anything else
    expect(dropPlan("ship", "loose", "inside", r)).toBeNull();
    expect(indentPlan("prod", r)).toBeNull(); // Tab would make this epic a story, and its own story cannot sit under one
    expect(dropPlan("loose", "infra", "inside", r)).not.toBeNull(); // a task has no such problem
    // a childless item is free to change kind
    expect(dropPlan("infra", "bench", "inside", r)).toMatchObject({ kind: "task" });
    const bench = r[0]!.children[0]!.children[0]!;
    expect(childrenFit(bench, "story")).toBe(true);
    expect(childrenFit(r[0]!.children[0]!, "story")).toBe(false);
    expect(planProblem({ id: "quality", parent_id: "infra", kind: "task", outline_position: 1 }, r[0]!.children[0])).toMatch(/holds story “Bench”/);
    expect(planProblem({ id: "bench", parent_id: "ship", kind: "story", outline_position: 1 }, bench)).toBeNull();
  });
  it("orders siblings by the outline position, not the column position", () => {
    const first = t("First", "initiative", null, { outline_position: 1, position: 50 });
    const second = t("Second", "initiative", null, { outline_position: 2, position: 5 });
    expect(buildTree([second, first]).map((n) => n.task.id)).toEqual(["first", "second"]);
    const roots2 = buildTree([first, second]);
    expect(reorderPlan("first", roots2, 1)!.outline_position).toBeGreaterThan(2);
  });
  it("sends only what changes", () => {
    const r = roots();
    const task = r[1]!.task;
    expect(planChanges({ id: task.id, parent_id: null, kind: "task", outline_position: 9 }, task)).toEqual({ outline_position: 9 });
    expect(planChanges({ id: task.id, parent_id: "x", kind: "story", outline_position: 9 }, task)).toEqual({ outline_position: 9, parent_id: "x", kind: "story" });
  });
});

describe("rollup display", () => {
  it("derives the status of an item from the work below it", () => {
    const task = t("E", "epic", null);
    expect(derivedStatus(task, undefined)).toBe("backlog");
    expect(derivedStatus(task, rollup({ total: 4, done: 4 }))).toBe("done");
    expect(derivedStatus(task, rollup({ total: 4, done: 1 }))).toBe("in_progress");
    expect(derivedStatus(task, rollup({ total: 4, in_progress: 1 }))).toBe("in_progress");
    expect(derivedStatus(task, rollup({ total: 4, blocked: 4 }))).toBe("blocked");
    expect(derivedStatus(task, rollup({ total: 4, open: 4 }))).toBe("not_started");
  });
  it("words the progress for a screen reader", () => {
    expect(progressText(rollup({ total: 8, done: 3, percent: 38, in_progress: 1, blocked: 1, overdue: 2 }))).toBe("38% done, 3 of 8, 1 in progress, 1 blocked, 2 overdue");
    expect(progressText(undefined)).toBe("");
  });
  it("names the nearest epic and story on a card", () => {
    expect(trailChip(undefined)).toBeNull();
    const c = trailChip([{ kind: "initiative", title: "Ship" }, { kind: "epic", title: "Quality" }, { kind: "story", title: "Bench" }])!;
    expect(c.text).toBe("Quality › Bench");
    expect(c.full).toBe("Initiative: Ship › Epic: Quality › Story: Bench");
    expect(trailChip([{ kind: "initiative", title: "Ship" }])!.text).toBe("Ship");
  });
});
