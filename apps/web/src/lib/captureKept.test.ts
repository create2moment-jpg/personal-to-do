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
