// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { allSavers, type Changes, clearOutbox, flushAllForUnload, KEEPALIVE_LIMIT, NoteSaver, readOutbox, releaseSaver, saverFor, type SendOptions } from "./noteSaver";

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
});
afterEach(() => {
  for (const s of allSavers()) {
    s.discard();
    s.dispose();
    releaseSaver(s.noteId);
  }
  vi.useRealTimers();
});

function make(id: string, send: (c: Changes, o: SendOptions) => Promise<{ rev: number }>) {
  const saver = saverFor(id, () => new NoteSaver<{ rev: number }>(id, { send, onSaved: () => undefined }));
  saver.setRev({ rev: 1, body: "stored text" });
  return saver;
}

describe("reloading while typing", () => {
  it("text typed while a save is in flight goes to the outbox and the page asks first", async () => {
    let finish: (v: { rev: number }) => void = () => undefined;
    let calls = 0;
    const saver = make("a1", () => (++calls === 1 ? new Promise((r) => (finish = r)) : Promise.resolve({ rev: 3 })));
    saver.queue({ body: "stored text first" });
    const first = saver.flush();
    await vi.advanceTimersByTimeAsync(10);
    expect(saver.saving).toBe(true);
    saver.queue({ body: "stored text first SECOND" }); // typed while the PATCH is in flight
    expect(flushAllForUnload()).toBe(true); // the browser asks
    const ob = readOutbox("a1");
    expect(ob?.pending).toEqual({ body: "stored text first SECOND" });
    expect(ob?.sending).toBe("stored text first");
    expect(ob?.known).toBe("stored text");
    finish({ rev: 2 });
    await first;
    await saver.flush();
    expect(readOutbox("a1")).toBeNull(); // saved after all: the outbox is cleared
    saver.dispose();
    releaseSaver("a1");
  });

  it("a note too big for a closing request is not sent with it: outbox + warning", async () => {
    const send = vi.fn(async () => ({ rev: 2 }));
    const saver = make("a2", send);
    const big = "x".repeat(KEEPALIVE_LIMIT + 10);
    saver.queue({ body: big });
    expect(flushAllForUnload()).toBe(true);
    expect(send).not.toHaveBeenCalled();
    expect(readOutbox("a2")?.pending.body).toBe(big);
    clearOutbox("a2");
    saver.discard();
    releaseSaver("a2");
  });

  it("a small note with nothing in flight is sent with a request that survives the page", async () => {
    const send = vi.fn(async (_c: Changes, _o: SendOptions) => ({ rev: 2 }));
    const saver = make("a3", send);
    saver.queue({ body: "short edit" });
    expect(flushAllForUnload()).toBe(false);
    await vi.advanceTimersByTimeAsync(5);
    expect(send).toHaveBeenCalledTimes(1);
    expect(send.mock.calls[0]![1]).toMatchObject({ unloading: true });
    saver.dispose();
    releaseSaver("a3");
  });

  it("an unsaved note deleted elsewhere keeps its outbox entry and warns", async () => {
    const saver = make("a4", async () => {
      throw Object.assign(new Error("gone"), { status: 404 });
    });
    saver.queue({ body: "typed" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.state).toBe("deleted");
    expect(flushAllForUnload()).toBe(true);
    expect(readOutbox("a4")?.pending.body).toBe("typed");
    saver.discard();
    releaseSaver("a4");
  });
});
