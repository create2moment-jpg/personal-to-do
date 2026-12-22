import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type LayoutsDoc, parseLayoutsDoc, stable } from "./layoutModel";
import { createLayoutStore } from "./layoutStore";

/**
 * Random days with the layouts: a few windows of one browser, sometimes a second device, a slow and unreliable server, reloads and
 * restored backups. Every edit writes a mark of its own into the layout, so at the end it is known exactly what must still be there.
 * The seeds are fixed: a failure repeats. More of them: LAYOUT_SEED=5000 LAYOUT_RUNS=200 npx vitest run src/lib/layoutStore.model.test.ts
 */

type Kit = ReturnType<typeof createLayoutStore>;
type Raw = Record<string, unknown>;

function random(seed: number) {
  let s = seed >>> 0;
  const next = () => {
    s = (s + 0x6d2b79f5) | 0;
    let t = Math.imul(s ^ (s >>> 15), 1 | s);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return { int: (n: number) => Math.floor(next() * n), chance: (p: number) => next() < p, pick: <T,>(a: readonly T[]): T => a[Math.floor(next() * a.length)]! };
}

class Box {
  map = new Map<string, string>();
  constructor(private changed: (k: string) => void = () => undefined) {}
  get = (k: string) => this.map.get(k) ?? null;
  set = (k: string, v: string | null) => {
    if (v === null) this.map.delete(k);
    else this.map.set(k, v);
    this.changed(k);
    return true;
  };
  keys = () => [...this.map.keys()];
}

interface Rules {
  devices: number;
  windows: number;
  faults: boolean;
  restore: boolean;
  steps: number;
}

class World {
  r: ReturnType<typeof random>;
  raw: Raw = {};
  saves = 0;
  backups: Raw[] = [{}];
  devices: { local: Box; offline: boolean; windows: Win[] }[] = [];
  marks = 0;
  parent = new Map<string, string>(); // mark -> the mark it was made on top of
  dropped = new Set<string>(); // the person deleted or undid it
  made = new Set<string>(); // layout ids made on purpose
  deleted = new Set<string>();
  log: string[] = [];
  constructor(seed: number, public rules: Rules) {
    this.r = random(seed);
    for (let d = 0; d < rules.devices; d++) {
      const dev = { local: null as unknown as Box, offline: false, windows: [] as Win[] };
      dev.local = new Box((k) => {
        // the other windows of this browser hear of it a moment later, in any order
        const from = Win.acting;
        for (const w of dev.windows) if (w !== from) setTimeout(() => w.open && w.act(() => w.kit.onStorage(k)), this.r.int(60));
      });
      this.devices.push(dev);
      for (let i = 0; i < (d === 0 ? rules.windows : 1); i++) dev.windows.push(new Win(this, d, i));
    }
  }
  windows = () => this.devices.flatMap((d) => d.windows).filter((w) => w.open);
  async request<T>(device: number, run: () => T): Promise<T> {
    const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
    const slow = this.r.chance(0.1) ? 6000 : 400;
    const lost = this.rules.faults && this.r.chance(0.08);
    await wait(this.r.int(slow));
    if (this.devices[device]!.offline || (lost && this.r.chance(0.5))) throw new Error("Failed to fetch");
    const out = run();
    await wait(this.r.int(slow)); // answers overtake each other
    if (this.devices[device]!.offline || lost) throw new Error("Failed to fetch"); // it was done, but nobody heard
    return out;
  }
  answer = () => ({ layouts: JSON.parse(JSON.stringify(this.raw)) as Raw, layouts_rev: stable(this.raw) });
  save(c: { layouts: Raw; expected_layouts_rev?: string }) {
    expect(c.expected_layouts_rev).toBeDefined();
    if (c.expected_layouts_rev !== stable(this.raw)) throw Object.assign(new Error("changed"), { status: 409 });
    this.raw = JSON.parse(JSON.stringify(c.layouts)) as Raw;
    this.saves++;
    if (this.r.chance(0.2)) this.backups.push(this.raw);
    return this.answer();
  }
}

const docIn = (box: Box): LayoutsDoc => parseLayoutsDoc((JSON.parse(box.get("ppos.layouts.v1") ?? "{}") as Raw).doc).doc;
const markOf = (l: { sidebar: { order: string[] } } | undefined) => l?.sidebar.order[0];
const marksIn = (d: LayoutsDoc) => new Map(d.own.map((l) => [l.id, markOf(l)]));

class Win {
  static acting: Win | null = null;
  kit!: Kit;
  open = true;
  session = new Box();
  undo: (() => void)[] = [];
  old: Raw[] = [];
  constructor(public w: World, public device: number, public nr: number) {
    this.load();
  }
  act<T>(fn: () => T): T {
    const before = Win.acting;
    Win.acting = this;
    try {
      return fn();
    } finally {
      Win.acting = before;
    }
  }
  load() {
    const { w } = this;
    this.undo = [];
    this.open = true;
    this.kit = this.act(() =>
      createLayoutStore({
        local: { ...w.devices[this.device]!.local, set: (k, v) => this.act(() => w.devices[this.device]!.local.set(k, v)) },
        session: this.session,
        load: () => w.request(this.device, w.answer),
        save: (c) => w.request(this.device, () => w.save(c)),
        onSettings: (s) => {
          const kit = this.kit;
          this.old.push(s.layouts as Raw);
          setTimeout(() => kit === this.kit && this.open && kit.adoptServerLayouts(s.layouts), 1); // what App does
        },
        lastSettings: () => undefined,
        toast: (_m, o) => void (o?.action && this.undo.push(o.action.onClick)),
        error: () => undefined,
        width: () => 1920,
      }),
    );
    this.kit.adoptServerLayouts(undefined);
  }
  leave() {
    this.act(() => this.kit.onLeave());
    this.kit.stop();
    this.open = false;
  }
  /** Do something the person asked for, and write down what it did to this browser's layouts. */
  user(what: string, fn: () => void, isUndo = false) {
    const { w } = this;
    const local = w.devices[this.device]!.local;
    const a = docIn(local);
    this.act(fn);
    const b = docIn(local);
    w.log.push(`${this.device}.${this.nr} ${what}`);
    this.note(a, b, isUndo);
  }
  note(a: LayoutsDoc, b: LayoutsDoc, isUndo: boolean) {
    const { w } = this;
    const was = marksIn(a);
    const is = marksIn(b);
    for (const [id, m] of is) {
      if (!was.has(id)) {
        w.made.add(id);
        w.deleted.delete(id);
        if (m) w.dropped.delete(m);
      } else if (was.get(id) !== m) {
        const m0 = was.get(id);
        if (isUndo) {
          if (m0) {
            w.dropped.add(m0);
            w.parent.delete(m0); // what it was made on is in force again
          }
          if (m) w.dropped.delete(m);
        } else if (m && m0 && !w.parent.has(m)) w.parent.set(m, m0);
      }
    }
    for (const [id, m] of was)
      if (!is.has(id)) {
        w.deleted.add(id);
        if (m && ![...is.values()].includes(m)) w.dropped.add(m);
      }
  }
  edit() {
    const m = `m${++this.w.marks}`;
    this.user(`edit ${m} (${this.kit.get().active.name})`, () => this.kit.updateActive((l) => ({ ...l, sidebar: { ...l.sidebar, order: [m] } })));
  }
  async editMode() {
    const { w } = this;
    const own = this.kit.get().doc.own;
    this.act(() => this.kit.startEdit(own.length && w.r.chance(0.7) ? w.r.pick(own).id : undefined));
    const m = `m${++w.marks}`;
    this.act(() => this.kit.editDraft((l) => ({ ...l, sidebar: { ...l.sidebar, order: [m] } })));
    await vi.advanceTimersByTimeAsync(w.r.int(3000));
    if (!this.open || !this.kit.get().draft) return;
    const kit = this.kit;
    const local = w.devices[this.device]!.local;
    // what the save does is written down at the moment it does it: other windows go on meanwhile
    let before = docIn(local);
    const save = async (o?: { asNew?: string; force?: boolean }) => {
      before = docIn(local);
      const off = kit.subscribe(() => {
        if (kit.get().draft) before = docIn(local);
      });
      const res = await this.act(() => kit.saveDraft(o));
      off();
      return res;
    };
    const p = save().then((r) => (r.ok || !r.conflict ? r : save(w.r.chance(0.5) ? { force: true } : { asNew: "Mine too" })));
    if (w.r.chance(0.2)) {
      await vi.advanceTimersByTimeAsync(w.r.int(500));
      if (this.open) this.act(() => kit.cancelEdit());
    }
    let r: Awaited<typeof p> | undefined;
    void p.then((x) => {
      r = x;
      if (x.ok) this.note(before, docIn(local), false);
    });
    for (let i = 0; i < 40 && !r; i++) await vi.advanceTimersByTimeAsync(500);
    expect(r).toBeDefined();
    w.log.push(`${this.device}.${this.nr} edit mode ${m}: ${JSON.stringify(r)}`);
  }
}

async function run(seed: number, rules: Rules) {
  const ids = random(seed + 1_000_000); // the ids too, so a failure repeats exactly
  vi.spyOn(crypto, "randomUUID").mockImplementation(() => Array.from({ length: 32 }, () => ids.int(16).toString(16)).join("") as ReturnType<typeof crypto.randomUUID>);
  const w = new World(seed, rules);
  const { r } = w;
  await vi.advanceTimersByTimeAsync(3000);
  for (let i = 0; i < rules.steps; i++) {
    const dev = r.int(w.devices.length);
    const win = r.pick(w.devices[dev]!.windows);
    if (!win.open) {
      win.session = new Box(); // the tab was closed: a new one
      win.load();
    }
    const own = win.kit.get().doc.own;
    const n = r.int(100);
    if (n < 40) win.edit();
    else if (n < 50) win.user("duplicate", () => void win.kit.duplicateLayout(own.length ? r.pick(own).id : "wide", "Copy"));
    else if (n < 57 && own.length) {
      const l = r.pick(own);
      win.user(`delete ${l.id}`, () => win.kit.deleteLayout(l.id));
    } else if (n < 65 && win.undo.length) win.user("undo", win.undo.pop()!, true);
    else if (n < 75) win.act(() => win.kit.activate(own.length && r.chance(0.7) ? r.pick(own).id : "balanced"));
    else if (n < 80) await win.editMode();
    else if (n < 85) {
      win.leave(); // a reload
      win.load();
    } else if (n < 88) win.leave();
    else if (n < 92 && win.old.length) win.act(() => win.kit.adoptServerLayouts(r.pick(win.old))); // an old answer turns up in the query cache
    else if (n < 96 && rules.faults) w.devices[dev]!.offline = !w.devices[dev]!.offline;
    else if (n >= 96 && rules.restore) {
      w.raw = r.pick(w.backups);
      w.log.push("restore");
    } else void win.act(() => win.kit.sync()); // back to this window
    await vi.advanceTimersByTimeAsync(r.chance(0.3) ? r.int(8000) : r.int(500));
  }
  for (const d of w.devices) d.offline = false;
  w.rules = { ...rules, faults: false };
  const quiet = async (rounds: number) => {
    for (let i = 0; i < rounds; i++)
      for (const win of w.windows()) {
        void win.kit.sync();
        await vi.advanceTimersByTimeAsync(15_000);
      }
  };
  for (const d of w.devices)
    for (const win of d.windows)
      if (!win.open) win.load();
  await quiet(3);
  const end = parseLayoutsDoc(w.raw).doc;
  const { saves } = w;
  await quiet(1);
  const tell = () => `seed ${seed}\n${w.log.join("\n")}\nend: ${end.own.map((l) => `${l.id} ${l.name} ${markOf(l) ?? "-"}`).join(", ")}`;

  // everyone agrees, and nothing goes on by itself
  expect(w.saves, tell()).toBe(saves);
  for (const win of w.windows()) {
    expect(stable(win.kit.get().doc), tell()).toBe(stable(end));
    expect(win.kit.get().sync).toBe("idle");
  }
  // a layout that was not deleted exists
  const have = new Set(end.own.map((l) => l.id));
  for (const id of w.made) if (!w.deleted.has(id)) expect(have.has(id), `layout ${id} is gone, ${tell()}`).toBe(true);
  // every edit is there, unless it was made further, undone or deleted by the person
  const marks = new Set(end.own.map(markOf));
  const further = new Set(w.parent.values());
  for (let m = 1; m <= w.marks; m++) {
    const id = `m${m}`;
    const used = w.parent.has(id) || w.log.some((x) => x.includes(`edit ${id} `));
    if (used && !w.dropped.has(id) && !further.has(id)) expect(marks.has(id), `edit ${id} is lost, ${tell()}`).toBe(true);
  }
  // no layout that nobody asked for, except a version kept because it was changed in two places
  const copies = end.own.filter((l) => !w.made.has(l.id));
  for (const c of copies) expect(c.name, tell()).toMatch(/\((other window|before the restore)\)/);
  if (rules.devices === 1 && !rules.restore) {
    expect(copies, tell()).toEqual([]); // the windows of one browser share their work: never two versions
    for (const id of w.deleted) expect(have.has(id), `${id} came back, ${tell()}`).toBe(false);
  }
  for (const win of w.windows()) win.kit.stop();
  return copies.length;
}

describe("random use of the layouts", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });
  const seeds = (from: number, n: number) => Array.from({ length: n }, (_, i) => from + i);
  const cases: [string, number, number, Rules][] = [
    ["one window", 100, 6, { devices: 1, windows: 1, faults: false, restore: false, steps: 45 }],
    ["one window and a bad connection", 200, 6, { devices: 1, windows: 1, faults: true, restore: false, steps: 45 }],
    ["three windows", 300, 8, { devices: 1, windows: 3, faults: false, restore: false, steps: 50 }],
    ["three windows and a bad connection", 400, 6, { devices: 1, windows: 3, faults: true, restore: false, steps: 50 }],
    ["two windows and a second device", 500, 10, { devices: 2, windows: 2, faults: true, restore: false, steps: 50 }],
    ["two devices and restored backups", 600, 10, { devices: 2, windows: 2, faults: true, restore: true, steps: 50 }],
  ];
  // found by a longer run: an edit lived on only in a duplicate, which was then deleted
  it("seed 880065: a restored backup and a duplicate", () => run(880065, cases[5]![3]), 30_000);
  it.each(cases)("%s: nothing is lost and nothing appears by itself", async (_name, from, n, rules) => {
    for (const seed of seeds(Number(process.env.LAYOUT_SEED ?? from), Number(process.env.LAYOUT_RUNS ?? n))) await run(seed, rules);
  }, process.env.LAYOUT_RUNS ? 900_000 : 30_000);
});
