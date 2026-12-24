import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mergeCopies } from "./fieldMerge";
import { FieldSaver, type FieldStore } from "./fieldSaver";

class Err extends Error {
  constructor(
    public status: number,
    msg = "x",
  ) {
    super(msg);
  }
}

function memStore(): FieldStore & { data: Map<string, string> } {
  const data = new Map<string, string>();
  return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v), removeItem: (k) => void data.delete(k) };
}

function setup(server = "", script: ((v: string, base: string) => void)[] = []) {
  const store = memStore();
  let onServer = server;
  const sent: { v: string; base: string; keepalive: boolean }[] = [];
  const events: string[] = [];
  const values: string[] = [];
  const saver = new FieldSaver(
    {
      key: "k",
      store,
      send: async (v, base, keepalive) => {
        sent.push({ v, base, keepalive });
        script.shift()?.(v, base);
        if (base !== onServer) throw new Err(409);
        onServer = v;
      },
      fetchServer: async () => onServer,
      onValue: (v) => values.push(v),
      notify: (e) => events.push(e.kind),
      now: () => new Date("2026-12-07T10:00:00Z"),
    },
    server,
  );
  return { saver, store, sent, events, values, setServer: (v: string) => (onServer = v), server: () => onServer };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("FieldSaver", () => {
  it("keeps a copy in storage while typing and drops it once the server confirmed", async () => {
    const t = setup();
    t.saver.change("a");
    expect(JSON.parse(t.store.data.get("k")!).value).toBe("a");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.server()).toBe("a");
    expect(t.store.data.has("k")).toBe(false);
    expect(t.saver.dirty).toBe(false);
  });

  it("sends with keepalive when the page is closing", async () => {
    const t = setup();
    t.saver.change("last words");
    await t.saver.flush(true);
    expect(t.sent).toEqual([{ v: "last words", base: "", keepalive: true }]);
  });

  it("a refused or lost save of a closing page is tried once, says nothing, and comes back at the next start", async () => {
    const t = setup("old");
    t.setServer("theirs, newer");
    t.saver.change("mine");
    await t.saver.flush(true);
    expect(t.sent).toEqual([{ v: "mine", base: "old", keepalive: true }]);
    expect(t.server()).toBe("theirs, newer");
    expect(t.events).toEqual([]);
    const next = setup("theirs, newer");
    next.store.setItem("k", t.store.getItem("k")!);
    expect(next.saver.recover("theirs, newer")).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(next.server()).toContain("theirs, newer");
    expect(next.server()).toContain("mine");
  });

  it("a failed save keeps the text, says so, retries and then says it is saved", async () => {
    const t = setup("", [() => { throw new Err(503, "Restoring"); }]);
    t.saver.change("precious");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.events).toEqual(["error"]);
    expect(t.store.data.has("k")).toBe(true);
    await vi.advanceTimersByTimeAsync(4100);
    expect(t.server()).toBe("precious");
    expect(t.events).toEqual(["error", "ok"]);
    expect(t.store.data.has("k")).toBe(false);
  });

  it("a stale save keeps both texts instead of overwriting", async () => {
    const t = setup("");
    t.setServer("TP-A"); // another tab saved
    t.saver.change(" +B");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.events).toContain("conflict");
    expect(t.server()).toContain("TP-A");
    expect(t.server()).toContain(" +B");
    expect(t.server()).toContain("Conflict copy");
    expect(t.saver.value).toBe(t.server());
  });

  it("a stale save of the very same text is not a conflict", async () => {
    const t = setup("");
    t.setServer("same");
    t.saver.change("same");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.events).toEqual([]);
    expect(t.server()).toBe("same");
    expect(t.store.data.has("k")).toBe(false);
  });

  it("brings back text that was never confirmed and sends it again", async () => {
    const t = setup("");
    t.store.setItem("k", JSON.stringify({ value: "typed before reload", base: "", at: "" }));
    expect(t.saver.recover("")).toBe(true);
    expect(t.values).toEqual(["typed before reload"]);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.server()).toBe("typed before reload");
  });

  it("a copy the server already has is dropped; one over older text keeps both", async () => {
    const t = setup("x");
    t.store.setItem("k", JSON.stringify({ value: "x", base: "", at: "" }));
    expect(t.saver.recover("x")).toBe(false);
    expect(t.store.data.has("k")).toBe(false);
    t.store.setItem("k", JSON.stringify({ value: "mine", base: "old", at: "" }));
    expect(t.saver.recover("x")).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.server()).toContain("x");
    expect(t.server()).toContain("mine");
  });

  it("takes the server's text only when nothing of ours is waiting", () => {
    const t = setup("a");
    t.saver.adopt("b");
    expect(t.saver.value).toBe("b");
    t.saver.change("mine");
    t.saver.adopt("c");
    expect(t.saver.value).toBe("mine");
  });

  it("mergeCopies puts the other text first", () => {
    const s = mergeCopies("", "server", "mine", new Date("2026-12-07T10:00:00Z"));
    expect(s.startsWith("server\n")).toBe(true);
    expect(s.endsWith("\nmine")).toBe(true);
  });

  it("B8-2: a reload while our own save was in flight is not a conflict", async () => {
    const t = setup("Ask");
    // the save of "Ask" reached the server; the page went away before the answer, with " more" typed after it
    t.store.setItem("k", JSON.stringify({ value: "Ask more", base: "", at: "", sent: ["Ask"] }));
    expect(t.saver.recover("Ask")).toBe(true);
    await vi.advanceTimersByTimeAsync(10);
    expect(t.server()).toBe("Ask more");
    expect(t.events).toEqual(["restored"]);
    expect(t.events).not.toContain("conflict");
  });

  it("B8-2: the same holds without a reload (an earlier send that looked failed had landed)", async () => {
    const t = setup("", [() => { throw new Err(0, "Failed to fetch"); }]);
    t.saver.change("one");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.events).toEqual(["error"]);
    t.setServer("one"); // the first send had in fact arrived
    t.saver.change("one two");
    await vi.advanceTimersByTimeAsync(700);
    expect(t.server()).toBe("one two");
    expect(t.events).not.toContain("conflict");
  });

  it("B8-4: retries never give up, with a capped wait, and resumes when the browser is back online", async () => {
    let up = false;
    const t = setup("", []);
    const d = (t.saver as unknown as { d: { send: (...a: unknown[]) => Promise<unknown> } }).d;
    const real = d.send;
    d.send = async (...a) => {
      if (!up) throw new Err(0, "Failed to fetch");
      return real(...a);
    };
    t.saver.change("offline words");
    await vi.advanceTimersByTimeAsync(700);
    await vi.advanceTimersByTimeAsync(10 * 60_000); // ten minutes of failures, still trying
    expect(t.events.filter((e) => e === "error").length).toBeGreaterThan(8);
    up = true;
    t.saver.resume(); // the `online` event
    await vi.advanceTimersByTimeAsync(10);
    expect(t.server()).toBe("offline words");
    expect(t.events.at(-1)).toBe("ok");
  });

  it("B8-1/P8-f: a refused (422) or deleted (404) field is not retried; Retry sends it once reopened", async () => {
    let final = true;
    const t = setup("", []);
    const d = (t.saver as unknown as { d: { send: (...a: unknown[]) => Promise<unknown> } }).d;
    const real = d.send;
    const statuses: (number | undefined)[] = [];
    d.send = async (...a) => {
      if (final) throw new Err(422, "reopen the review to edit it");
      return real(...a);
    };
    (t.saver as unknown as { d: { notify: (e: { kind: string; status?: number }) => void } }).d.notify = (e) => {
      t.events.push(e.kind);
      statuses.push(e.status);
    };
    t.saver.change("late words");
    await vi.advanceTimersByTimeAsync(700);
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(statuses).toEqual([422]); // one failure, no automatic retries
    expect(t.saver.failing).toBe(true);
    final = false;
    await t.saver.retry();
    expect(t.server()).toBe("late words");
  });
});

describe("FieldSaver, one-line fields and reverted text", () => {
  it("asks before replacing a text changed elsewhere, and sends nothing until answered", async () => {
    const store = memStore();
    let server = "theirs";
    const asked: { mine: () => void; theirs: () => void }[] = [];
    const make = () =>
      new FieldSaver(
        {
          key: "k",
          store,
          send: async (v, base) => {
            if (base !== server) throw new Err(409);
            server = v;
          },
          fetchServer: async () => server,
          onValue: () => undefined,
          notify: () => undefined,
          ask: (_theirs, _mine, choose) => asked.push(choose),
        },
        "old",
      );
    const first = make();
    first.change("mine");
    await first.flush();
    expect(server).toBe("theirs");
    expect(store.data.get("k")).toContain("mine");
    asked[0]!.mine();
    await vi.runAllTimersAsync();
    expect(server).toBe("mine");
    expect(store.data.has("k")).toBe(false);
  });

  it("sends the old text again when it is typed back after a save that may have arrived", async () => {
    const t = setup("old");
    t.saver.change("new");
    t.setServer("new"); // it arrived, the answer did not
    t.saver.change("new");
    const lost = t.saver.flush();
    await lost;
    t.saver.change("old");
    await t.saver.flush();
    await vi.runAllTimersAsync();
    expect(t.server()).toBe("old");
  });
});
