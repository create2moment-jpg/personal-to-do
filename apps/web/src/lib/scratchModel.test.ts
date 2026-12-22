/**
 * A randomised model of the Scratchpad saver: two or three windows of one browser, one server, and a person (and a
 * network) doing awful things. Every typed token must still be somewhere at the end: in an open pad, in the archive or
 * the trash on the server. Seeds are fixed, so a failure can be replayed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ScratchStore } from "./scratchStore";
import { FakeServer, MemStorage } from "./scratchTestKit";

function rng(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const TOKEN = /\[(\d+)\]/g;
const tokensOf = (texts: string[]) => new Set(texts.flatMap((t) => [...t.matchAll(TOKEN)].map((m) => Number(m[1]))));

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

async function simulate(seed: number, steps: number, windows: number, solo = false) {
  const rand = rng(seed);
  const pick = <T>(xs: T[]): T | undefined => xs[Math.floor(rand() * xs.length)];
  const server = new FakeServer();
  server.jitter = true; // every call takes a random time each way, answers overtake each other
  const forever = new Map<string, number>(); // pads deleted for good, and the step; typing into one again lifts the rule
  const fragile = new Set<number>(); // typed while the disk was full: only safe once saved
  const storage = new MemStorage();
  storage.onRemove = (k) => log.push(`${step} REMOVE ${k.slice(k.indexOf('pad.'))} ${new Error().stack?.split('\n').slice(2, 5).map((l) => l.trim().split(' ')[1]).join('<')}`);
  let idN = 0;
  let winN = 0;
  const open = (): ScratchStore => new ScratchStore({ api: server.api, storage, newId: () => `p${seed}-${++idN}`, backoffMs: [100, 300, 900], windowId: `w${++winN}` });
  const wins: ScratchStore[] = [];
  const typed = new Set<number>();
  const excused = new Set<number>();
  let token = 0;
  const closed: { w: number; id: string }[] = [];
  const log: string[] = [];
  const edits: { w: number; rec: ReturnType<ScratchStore["recordEdit"]> }[] = [];
  const L = (m: string) => log.push(`${step} ${m}`);
  let step = 0;
  let backup: Map<string, unknown> | null = null;
  let lastRestore = -1000;

  const start = async (s: ScratchStore) => {
    let done = false;
    const p = s.start().then(() => (done = true));
    for (let i = 0; i < 400 && !done; i++) await vi.advanceTimersByTimeAsync(20);
    await p;
  };
  const storageTokens = () => tokensOf([...storage.data.entries()].filter(([k]) => k.includes(".pad.")).map(([, v]) => (JSON.parse(v) as { body: string }).body));
  const liveTokens = () => tokensOf(wins.flatMap((w) => w.getSnapshot().pads.map((p) => p.body)));
  const serverTokens = () => tokensOf(server.texts());
  const whereIs = (t: number) => [
    ...[...server.pads.values()].filter((p) => p.body.includes(`[${t}]`)).map((p) => `server:${p.id}(${p.archived_at ? "arch" : p.deleted ? "del" : "open"})`),
    ...wins.flatMap((w, i) => w.getSnapshot().pads.filter((p) => p.body.includes(`[${t}]`)).map((p) => `w${i}:${p.id}`)),
    ...[...storage.data.entries()].filter(([k, v]) => k.includes(".pad.") && v.includes(`[${t}]`)).map(([k]) => `storage:${k.slice(k.indexOf("pad."))}`),
  ];

  for (let i = 0; i < windows; i++) {
    const w = open();
    wins.push(w);
    await start(w);
  }

  for (step = 0; step < steps; step++) {
    const wi = Math.floor(rand() * wins.length);
    const w = wins[wi]!;
    const snap = w.getSnapshot();
    let r = rand();
    // one window and a calm network: no crash, outage, restore, broken pad, full disk or deletion for good
    if (solo && (r >= 0.74 && r < 0.83 || r >= 0.9)) r = 0.99;
    if (r < 0.34) {
      const pad = pick(snap.pads);
      if (pad) {
        const n = ++token;
        w.setBody(pad.id, rand() < 0.8 ? `${pad.body} [${n}]` : `[${n}] ${pad.body}`);
        typed.add(n);
        if (storage.full) fragile.add(n);
        forever.delete(pad.id);
        L(`w${wi} types [${n}] into ${pad.id}`);
      }
    } else if (r < 0.4) {
      const n = ++token;
      const id = w.newPad(`new [${n}]`);
      typed.add(n);
      if (storage.full) fragile.add(n);
      L(`w${wi} new pad ${id} [${n}]`);
    } else if (r < 0.45) {
      w.newPad();
      L(`w${wi} new blank pad`);
    } else if (r < 0.52) {
      const pad = pick(snap.pads);
      if (pad) {
        const res = w.close(pad.id);
        L(`w${wi} close ${pad.id} -> ${res}`);
        if (res === "archived") closed.push({ w: wi, id: pad.id });
      }
    } else if (r < 0.56) {
      const c = closed.length ? closed.splice(Math.floor(rand() * closed.length), 1)[0] : undefined;
      if (c) {
        void wins[c.w]!.reopen(c.id);
        L(`w${c.w} reopen ${c.id}`);
      }
    } else if (r < 0.6) {
      const pad = pick(snap.pads);
      if (pad) {
        w.move(pad.id, Math.floor(rand() * snap.pads.length));
        L(`w${wi} move ${pad.id}`);
      }
    } else if (r < 0.62) {
      // a clean-up tool, and its undo (by pad id, whatever tab is showing)
      const pad = pick(snap.pads);
      if (pad && pad.body.length > 6) {
        const before = pad.body.slice(0, 6);
        const after = before.replace(/\s+/g, " ").toUpperCase();
        if (after !== before) {
          const rec = w.recordEdit(pad.id, 0, before, after);
          w.setBody(pad.id, after + pad.body.slice(6));
          edits.push({ w: wi, rec });
          L(`w${wi} clean-up in ${pad.id}`);
        }
      }
    } else if (r < 0.64) {
      const e = edits.length ? edits.splice(Math.floor(rand() * edits.length), 1)[0] : undefined;
      if (e) {
        wins[e.w]!.undoEdit(e.rec);
        L(`w${e.w} undo clean-up in ${e.rec.padId}`);
      }
    } else if (r < 0.645) {
      const pad = pick(snap.pads);
      if (pad) w.select(pad.id);
    } else if (r < 0.7) {
      void w.refresh();
      L(`w${wi} refresh`);
    } else if (r < 0.74) {
      w.flushOnHide();
      L(`w${wi} hide`);
    } else if (r < 0.78 && !storage.full) {
      // a crash or a reload: the window's memory is gone, the browser's storage stays
      for (const t of fragile) excused.add(t); // typed while the disk was full and not saved yet: a crash now cannot be helped
      w.dispose();
      L(`w${wi} CRASH`);
      const fresh = open();
      wins[wi] = fresh;
      await start(fresh);
    } else if (r < 0.83) {
      server.down = !server.down;
      L(`server down=${server.down}`);
    } else if (r < 0.88) {
      server.loseReplies = 1 + Math.floor(rand() * 2);
      L(`lose replies`);
    } else if (r < 0.9) {
      backup = server.backup();
      L(`backup`);
    } else if (r < 0.915 && backup) {
      // an older backup comes back: what only the server had is gone by the owner's own act
      const before = serverTokens();
      const kept = new Set([...tokensOf([...(backup as Map<string, { body: string }>).values()].map((p) => p.body)), ...storageTokens()]);
      for (const t of before) if (!kept.has(t)) excused.add(t);
      server.restoreBackup(backup as never);
      lastRestore = step;
      forever.clear(); // after a restore every window has to revive what it holds: the rule is for calm times
      L(`RESTORE excused=${[...excused]}`);
    } else if (r < 0.93) {
      const pad = pick(snap.pads);
      if (pad) {
        server.broken.has(pad.id) ? server.broken.delete(pad.id) : server.broken.add(pad.id);
        L(`toggle broken ${pad.id}`);
      }
    } else if (r < 0.945) {
      // (not soon after a restore: until a window has read the server again it cannot know its saved text is gone)
      if (storage.full || step - lastRestore > 80) storage.full = !storage.full;
      L(`disk full=${storage.full}`);
    } else if (r < 0.96) {
      // "Delete forever" in another window: only a pad that every window holds as saved, nothing unsaved anywhere
      const clean = [...server.pads.values()].filter((sp) => {
        const live = wins.flatMap((x) => x.getSnapshot().pads).filter((q) => q.id === sp.id);
        const recs = [...storage.data.entries()].filter(([k]) => k.includes(`.pad.${sp.id}.`)).map(([, v]) => JSON.parse(v) as { baseBody: string | null; baseTitle: string; body: string; title: string; rev: number });
        return sp.body !== "" && live.every((q) => q.body === sp.body) && recs.every((q) => q.rev > 0 && (q.baseBody === null || q.baseBody === q.body) && q.title === q.baseTitle);
      });
      const sp = pick(clean);
      if (sp) {
        for (const t of tokensOf([sp.body])) excused.add(t);
        server.pads.delete(sp.id);
        forever.set(sp.id, step);
        L(`delete forever ${sp.id}`);
      }
    } else {
      /* a quiet moment */
    }
    await vi.advanceTimersByTimeAsync(Math.floor(rand() * 700));
    // at every moment, anything typed is on the server or in this browser's records
    const here = new Set([...serverTokens(), ...storageTokens()]); // memory does not count: any window may crash
    for (const t of [...fragile]) if (here.has(t)) fragile.delete(t);
    const gone = [...typed].find((t) => !here.has(t) && !excused.has(t) && !fragile.has(t));
    if (gone !== undefined) {
      const where = log.find((l) => l.includes(`[${gone}]`)) ?? "";
      const pad = where.match(/(p\d+-\d+)/)?.[1] ?? "";
      const rows = log.filter((l) => l.includes(pad) || /CRASH|RESTORE|down=|lose/.test(l)).filter((l) => Number(l.split(" ")[0]) >= Number(where.split(" ")[0]));
      return { log: [`step ${step}: token ${gone} vanished; now in ${JSON.stringify(whereIs(gone))}; records of that pad: ${[...storage.data.entries()].filter(([k]) => k.includes(where.match(/(p\d+-\d+)/)?.[1] ?? 'zzz')).map(([k, v]) => k.slice(k.indexOf('pad.')) + '=' + v.slice(v.indexOf('"body"'), v.indexOf('"body"') + 60)).join(' ;; ')}`, where, ...rows.slice(0, 60)], lost: [gone], copies: 0, returned: [] as string[], typed: typed.size, excused: excused.size, idle: false };
    }
  }

  // calm: everything reachable, every window reloaded, time to settle
  storage.full = false;
  server.down = false;
  server.loseReplies = 0;
  server.broken.clear();
  server.tooLarge.clear();
  // windows that were open all along save what the full disk kept from the browser's records
  for (let round = 0; round < 3; round++) {
    for (const w of wins) void w.flush();
    await vi.advanceTimersByTimeAsync(2000);
  }
  for (let i = 0; i < wins.length; i++) {
    wins[i]!.dispose();
    wins[i] = open();
    await start(wins[i]!);
  }
  for (let round = 0; round < 8; round++) {
    await vi.advanceTimersByTimeAsync(3000);
    for (const w of wins) {
      void w.refresh();
      void w.flush();
    }
    await vi.advanceTimersByTimeAsync(300);
  }
  const found = new Set([...serverTokens(), ...liveTokens()]);
  const lost = [...typed].filter((t) => !found.has(t) && !excused.has(t));
  if (lost.length) {
    const t0 = lost[0]!;
    const where = log.find((l) => l.includes(`[${t0}]`)) ?? "";
    const pad = where.match(/(p\d+-\d+)/)?.[1] ?? "";
    const rows = log.filter((l) => l.includes(pad) || /CRASH|RESTORE|server down|lose|delete forever|disk/.test(l)).filter((l) => Number(l.split(" ")[0]) >= Number(where.split(" ")[0]));
    const sv = server.pads.get(pad);
    log.length = 0;
    log.push(`token ${t0}: ${where}; now in ${JSON.stringify(whereIs(t0))}; storage rec ${[...storage.data.entries()].filter(([, v]) => v.includes(`[${t0}]`)).map(([k, v]) => k + ' ' + v.slice(0, 260)).join(' || ')}`, `server pad ${pad}: ${JSON.stringify(sv)?.slice(0, 300)}`, ...rows.filter((l) => l.includes(pad)).slice(0, 60));
  }
  const copies = [...server.pads.values()].filter((p) => p.title.includes("(other window)")).length + wins.flatMap((w) => w.getSnapshot().pads).filter((p) => p.title.includes("(other window)")).length;
  const returned = [...forever.keys()].filter((id) => server.pads.has(id) || wins.some((w) => w.getSnapshot().pads.some((p) => p.id === id)) || [...storage.data.keys()].some((k) => k.includes(`.pad.${id}.`)));
  if (returned.length) {
    const id = returned[0]!;
    log.splice(0, log.length, `${id}: server ${JSON.stringify(server.pads.get(id))?.slice(0, 200)}; live ${wins.map((w, i) => (w.getSnapshot().pads.some((p) => p.id === id) ? `w${i}` : "")).join("")}; records ${[...storage.data.entries()].filter(([k]) => k.includes(`.pad.${id}.`)).map(([k, v]) => k.slice(k.indexOf("pad.")) + v.slice(v.indexOf('"rev"'), v.indexOf('"rev"') + 40)).join(" ;; ")}`, ...log.filter((l) => l.includes(id) || /delete forever|CRASH|RESTORE/.test(l)).slice(-25));
  }
  return { log, lost, copies, returned, typed: typed.size, excused: excused.size, idle: wins.every((w) => w.idle) };
}

describe("model: nothing typed is ever lost", () => {
  for (const [seed, windows] of [
    [1, 2],
    [2, 3],
    [3, 2],
    [4, 3],
    [5, 2],
    [6, 3],
    [7, 2],
    [8, 3],
  ] as const) {
    it(`seed ${seed} with ${windows} windows`, async () => {
      const r = await simulate(seed, 600, windows);
      expect(r.lost, r.log.join("\n")).toEqual([]);
      expect(r.returned, r.log.join("\n")).toEqual([]);
      expect(r.idle).toBe(true);
      expect(r.typed).toBeGreaterThan(50);
    }, 20_000);
  }
});

describe("model: one window never makes a copy of its own pads", () => {
  for (const seed of [11, 12, 13, 14]) {
    it(`seed ${seed}`, async () => {
      const r = await simulate(seed, 700, 1, true);
      expect(r.lost, r.log.join("\n")).toEqual([]);
      expect(r.copies, "an (other window) pad appeared with a single window").toBe(0);
    }, 20_000);
  }
});
