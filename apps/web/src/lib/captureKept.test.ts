// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

const load = () => import("./captureKept");
beforeEach(() => {
  window.localStorage.clear();
  vi.resetModules();
});

describe("what quick capture keeps until it is answered", () => {
  it("is offered by the next page, once, and stays until it is forgotten", async () => {
    const before = await load();
    before.keep({ text: "call the bank", key: "k1", own: "please call the bank" });
    before.keep({ text: "done one", key: "k2" });
    before.forget("k2");
    expect(await before.orphans(async () => false)).toEqual([]); // its own page is not gone

    vi.resetModules();
    const next = await load();
    expect(await next.orphans(async () => true)).toEqual([]); // the other page still runs
    expect(await next.orphans(async () => false)).toEqual([{ text: "call the bank", key: "k1", own: "please call the bank" }]);
    expect(await next.orphans(async () => false)).toEqual([]); // taken over by this page

    vi.resetModules();
    const third = await load();
    expect((await third.orphans(async () => false)).map((l) => l.key)).toEqual(["k1"]); // closed again, not dealt with
    third.forget("k1");
    expect(Object.keys(window.localStorage).filter((k) => k.startsWith("ppos:capture:"))).toEqual([]);
  });
});

describe("the workspace a kept text belongs to", () => {
  it("is the only one it is offered in; elsewhere it stays stored", async () => {
    const before = await load();
    before.setWorkspace("one");
    before.keep({ text: "for one", key: "w1" });
    vi.resetModules();
    const other = await load();
    other.setWorkspace("two");
    expect(await other.orphans(async () => false)).toEqual([]);
    expect(window.localStorage.getItem("ppos:capture:w1")).toContain("for one");
    other.setWorkspace("one");
    expect((await other.orphans(async () => false)).map((l) => l.key)).toEqual(["w1"]);
  });
});

describe("a line that was refused", () => {
  const storedNow = () => JSON.parse(window.localStorage.getItem("ppos:capture:k9") ?? "null") as { refused?: boolean } | null;
  const restored = new Error("Data was restored — reload this page before saving anything");
  const line = () => ({ text: "words", key: "k9" });

  it("because of a restore is surely not saved, and the next page knows it", async () => {
    const { keep, notSent, sending } = await load();
    const l = line();
    keep(l);
    notSent(l, restored);
    expect(storedNow()?.refused).toBe(true);
    sending(l); // on its way again: nobody knows until the answer comes
    expect(storedNow()?.refused).toBeUndefined();
    notSent(l, restored);
    vi.resetModules();
    expect((await (await load()).orphans(async () => false))[0]?.refused).toBe(true);
  });

  it("after a try without an answer is not sure, also on the next page", async () => {
    const { keep, notSent } = await load();
    const l = line();
    keep(l);
    notSent(l, new TypeError("no answer"));
    notSent(l, restored);
    expect(storedNow()?.refused).toBeUndefined();
    vi.resetModules();
    const next = await load();
    const [again] = await next.orphans(async () => false);
    next.notSent(again!, restored);
    expect(storedNow()?.refused).toBeUndefined();
  });

  it("and is in memory only is not put into the browser", async () => {
    const { notSent } = await load();
    notSent(line(), restored);
    expect(storedNow()).toBeNull();
  });
});
