import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { conflictCopy, FieldSaver, type FieldStore } from "./fieldSaver";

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

  it("conflictCopy puts the other text first", () => {
    const s = conflictCopy("server", "mine", new Date("2026-12-07T10:00:00Z"));
    expect(s.startsWith("server\n")).toBe(true);
    expect(s.endsWith("\nmine")).toBe(true);
  });
});
