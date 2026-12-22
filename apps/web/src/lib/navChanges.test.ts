import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { stable } from "./layoutModel";
import { createLayoutStore } from "./layoutStore";
import { DEFAULT_NAV_PREFS, moveNavItem, resolveNav, sanitizeNavPrefs, setNavPrefs, toggleNavHidden } from "./navPrefs";

/**
 * Settings > Sidebar: a change made right after another one. Each change is worked out from what the list shows at that moment,
 * as the page does, while the server's answers are slow or fast and come before, between or after the changes.
 */

type Kit = ReturnType<typeof createLayoutStore>;
const kit = vi.hoisted(() => ({ now: null as unknown }));
vi.mock("./layoutStore", async (original) => ({
  ...(await original<typeof import("./layoutStore")>()),
  updateActive: (fn: Parameters<Kit["updateActive"]>[0]) => (kit.now as Kit).updateActive(fn),
}));

const box = (map = new Map<string, string>()) => ({
  get: (k: string) => map.get(k) ?? null,
  set: (k: string, v: string | null) => (v === null ? map.delete(k) : map.set(k, v), true),
  keys: () => [...map.keys()],
});

class Server {
  raw: unknown = {};
  ms = 0;
  wait = () => new Promise((r) => setTimeout(r, this.ms / 2));
  answer = async () => {
    const a = { layouts: structuredClone(this.raw), layouts_rev: stable(this.raw) };
    await this.wait();
    return a;
  };
  load = async () => {
    await this.wait();
    return this.answer();
  };
  save = async (c: { layouts: Record<string, unknown>; expected_layouts_rev?: string }) => {
    await this.wait();
    if (c.expected_layouts_rev !== stable(this.raw)) throw Object.assign(new Error("changed"), { status: 409 });
    this.raw = structuredClone(c.layouts);
    return this.answer();
  };
}

function open(server: Server, local = box()): Kit {
  const k: Kit = createLayoutStore({
    local,
    session: box(),
    load: server.load,
    save: server.save,
    onSettings: (s) => void setTimeout(() => k.adoptServerLayouts(s.layouts), 0),
    lastSettings: () => undefined,
    toast: () => undefined,
    error: () => undefined,
    width: () => 1920,
  });
  return k;
}

const prefs = (k: Kit) => sanitizeNavPrefs(k.get().active.sidebar);
const shown = (k: Kit) => resolveNav(prefs(k)).flatMap((g) => g.items.map((i) => i.id as string));
const moveWeekUp = (k: Kit) => ((kit.now = k), setNavPrefs(moveNavItem(prefs(k), "week", -1)));
const hideSprint = (k: Kit) => ((kit.now = k), setNavPrefs(toggleNavHidden(prefs(k), "sprint")));
const later = (ms: number) => vi.advanceTimersByTimeAsync(ms);

beforeEach(() => void vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

const asSet = resolveNav(toggleNavHidden(moveNavItem(DEFAULT_NAV_PREFS, "week", -1), "sprint")).flatMap((g) => g.items.map((i) => i.id as string));

describe("two sidebar changes, one right after the other", () => {
  for (const ms of [0, 100, 900, 3000])
    for (const own of ["no layout of one's own yet", "an own Balanced from another browser"])
      it(`both stay, answers after ${ms} ms, ${own}`, async () => {
        // the first change comes `before` ms after the page opened, the second `between` ms after that
        for (const before of [0, 50, 500, 2000, 4000])
          for (const between of [0, 60, 699, 701, 800, 1700, 3500]) {
            const server = new Server();
            if (own.startsWith("an own")) {
              const other = open(server);
              other.updateActive((l) => ({ ...l, sidebar: { ...l.sidebar, mode: "icons", hidden: ["people"] } }));
              await later(3000);
            }
            server.ms = ms;
            const local = box();
            const k = open(server, local);
            await later(before);
            moveWeekUp(k);
            await later(between);
            hideSprint(k);
            const at = `first change after ${before} ms, second ${between} ms later`;
            const want = () => asSet.filter((id) => id !== "people" || !k.get().active.sidebar.hidden.includes(id)); // the own copy hides People
            expect(shown(k), at).toEqual(want());
            const again = open(server, local); // a reload at once
            expect(shown(again), `${at}, reloaded`).toEqual(want());
            await later(20_000);
            expect(shown(k), `${at}, saved`).toEqual(want());
            expect(k.get().active.sidebar.hidden, at).toContain("sprint");
            const stored = ((server.raw as { own?: { id: string; sidebar: { hidden: string[] } }[] }).own ?? []).find((l) => l.id === k.get().activeId);
            expect(stored?.sidebar.hidden, `${at}, on the server`).toContain("sprint");
          }
      });
});
