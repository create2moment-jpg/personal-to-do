// @vitest-environment jsdom
// The outbox is per note AND per tab: a tab clears only its own entry, and what a closed or crashed tab left is recovered once.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimOutboxes, clearOutbox, HEARTBEAT_MS, LEASE_MS, type OutboxEntry, readOutbox, tabId, writeOutbox } from "./noteSaver";
import { planRecovery } from "./noteRecover";

const entry = (over: Partial<OutboxEntry> = {}): OutboxEntry => ({ pending: { body: "typed" }, known: "base", at: 1, ...over });
const put = (id: string, owner: string, e: OutboxEntry) => localStorage.setItem(`ppos.note-outbox.${id}.${owner}`, JSON.stringify(e));

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => vi.useRealTimers());

describe("per-tab outbox", () => {
  it("clears only its own entry", () => {
    put("n1", "other-tab", entry({ pending: { body: "theirs" } }));
    writeOutbox("n1", entry({ pending: { body: "mine" } }));
    expect(readOutbox("n1")?.pending.body).toBe("mine");
    clearOutbox("n1");
    expect(readOutbox("n1")).toBeNull();
    expect(localStorage.getItem("ppos.note-outbox.n1.other-tab")).not.toBeNull(); // untouched
  });

  it("recovers what a closed tab left, once, and only through done()", () => {
    put("n2", "gone-tab", entry({ pending: { body: "left behind" } }));
    const found = claimOutboxes("n2", { ownIsLeftover: false });
    expect(found.map((f) => f.entry.pending.body)).toEqual(["left behind"]);
    expect(claimOutboxes("n2", { ownIsLeftover: false })).toEqual([]); // already being recovered
    expect(localStorage.getItem("ppos.note-outbox.n2.gone-tab")).not.toBeNull(); // still there until it is safe
    found[0]!.done();
    expect(localStorage.getItem("ppos.note-outbox.n2.gone-tab")).toBeNull();
  });

  it("leaves a live tab's entry alone, and takes it once the lease is over", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    tabId();
    put("n3", "live-tab", entry());
    localStorage.setItem("ppos.tab-live.live-tab", String(Date.now()));
    expect(claimOutboxes("n3", { ownIsLeftover: false })).toEqual([]);
    vi.setSystemTime(1_000_000 + LEASE_MS + HEARTBEAT_MS);
    const found = claimOutboxes("n3", { ownIsLeftover: false });
    expect(found).toHaveLength(1);
    found[0]!.release();
  });

  it("does not take an entry another tab has just claimed", () => {
    put("n4", "gone-tab", entry());
    localStorage.setItem("ppos.outbox-claim.n4.gone-tab", JSON.stringify({ by: "someone-else", at: Date.now() }));
    expect(claimOutboxes("n4", { ownIsLeftover: false })).toEqual([]);
  });

  it("keeps this tab's own earlier-load entry apart from new typing", () => {
    writeOutbox("n5", entry({ pending: { body: "from before the reload" } }));
    const found = claimOutboxes("n5", { ownIsLeftover: true });
    expect(found).toHaveLength(1);
    expect(readOutbox("n5")).toBeNull(); // moved out of the slot new typing writes to
    writeOutbox("n5", entry({ pending: { body: "new typing" } }));
    expect(found[0]!.entry.pending.body).toBe("from before the reload");
    found[0]!.done();
    expect(readOutbox("n5")?.pending.body).toBe("new typing");
  });
});

describe("planRecovery", () => {
  const stored = { body: "base", title: "T" };
  it("drops what was saved after all", () => {
    expect(planRecovery(entry({ pending: { body: "base" } }), stored, false)).toEqual({ kind: "drop" });
  });
  it("queues text typed on top of the stored note", () => {
    expect(planRecovery(entry(), stored, false)).toEqual({ kind: "queue", changes: { body: "typed" } });
  });
  it("makes a copy when the note moved on, or this tab has text of its own", () => {
    expect(planRecovery(entry(), { body: "changed elsewhere", title: "T" }, false)).toEqual({ kind: "copy", body: "typed" });
    expect(planRecovery(entry(), stored, true)).toEqual({ kind: "copy", body: "typed" });
  });
});
