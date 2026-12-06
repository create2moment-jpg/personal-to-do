import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Changes, describeSaveError, NoteSaver, type SendOptions } from "./noteSaver";

class Err extends Error {
  constructor(
    public status: number | undefined,
    msg = "x",
  ) {
    super(msg);
  }
}

function setup(script: ((c: Changes, o: SendOptions) => unknown)[] = []) {
  const calls: { changes: Changes; opts: SendOptions }[] = [];
  let rev = 0;
  const saver = new NoteSaver<{ rev: number }>("n1", {
    send: async (changes, opts) => {
      calls.push({ changes, opts });
      const step = script.shift();
      if (step) {
        const r = step(changes, opts);
        if (r instanceof Error) throw r;
      }
      return { rev: ++rev };
    },
    onSaved: () => undefined,
  });
  saver.setRev(0);
  return { saver, calls };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("NoteSaver", () => {
  it("saves after a pause, each save based on the revision the last one returned", async () => {
    const { saver, calls } = setup();
    saver.queue({ body: "a" });
    saver.queue({ body: "ab" });
    expect(saver.state).toBe("dirty");
    await vi.advanceTimersByTimeAsync(700);
    saver.queue({ body: "abc" });
    await saver.flush();
    expect(calls.map((c) => [c.changes.body, c.opts.baseRev])).toEqual([["ab", 0], ["abc", 1]]);
    expect(saver.state).toBe("saved");
  });

  it("keeps the text after a failure, says so, retries with backoff and then saves", async () => {
    const { saver, calls } = setup([() => new Err(undefined), () => new Err(503)]);
    saver.queue({ body: "precious text" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.state).toBe("error");
    expect(saver.message).toMatch(/kept/);
    expect(saver.unsaved).toEqual({ body: "precious text" });
    saver.queue({ body: "precious text, more" }); // typing on while it is down
    await vi.advanceTimersByTimeAsync(1000);
    expect(saver.state).toBe("error"); // 503 this time
    await vi.advanceTimersByTimeAsync(2000);
    expect(saver.state).toBe("saved");
    expect(calls.at(-1)!.changes.body).toBe("precious text, more");
    expect(saver.hasPending).toBe(false);
  });

  it("Retry now tries at once", async () => {
    const { saver, calls } = setup([() => new Err(undefined)]);
    saver.queue({ body: "x" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.state).toBe("error");
    await saver.retryNow();
    expect(saver.state).toBe("saved");
    expect(calls).toHaveLength(2);
  });

  it("a stale save is a conflict: nothing is retried and the text stays until the person decides", async () => {
    const { saver, calls } = setup([() => new Err(409)]);
    saver.queue({ body: "mine" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.state).toBe("conflict");
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    expect(saver.unsaved).toEqual({ body: "mine" });
    saver.queue({ body: "mine, more" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1); // typing does not hammer the server
    await saver.overwriteWithMine();
    expect(calls.at(-1)!.opts.baseRev).toBeNull();
    expect(calls.at(-1)!.changes.body).toBe("mine, more");
    expect(saver.state).toBe("saved");
  });

  it("discard drops the unsaved text for 'load theirs'", async () => {
    const { saver } = setup([() => new Err(409)]);
    saver.queue({ body: "mine" });
    await vi.advanceTimersByTimeAsync(700);
    saver.discard();
    saver.setRev(7);
    expect(saver.state).toBe("saved");
    expect(saver.hasPending).toBe(false);
    expect(saver.revision).toBe(7);
  });

  it("a committed title is saved at once and not with the body's pause", async () => {
    const { saver, calls } = setup();
    saver.queue({ body: "typing" });
    await saver.commit({ title: "Final title" });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.changes).toEqual({ body: "typing", title: "Final title" });
  });

  it("snapshot sends a version request after saving what is pending", async () => {
    const { saver, calls } = setup();
    saver.queue({ body: "x" });
    await saver.snapshot();
    expect(calls.map((c) => [c.changes, c.opts.snapshot])).toEqual([[{ body: "x" }, false], [{}, true]]);
  });

  it("a locked note waits for the password: no retry loop", async () => {
    const { saver, calls } = setup([() => new Err(423)]);
    saver.queue({ body: "x" });
    await vi.advanceTimersByTimeAsync(700);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saver.state).toBe("error");
    expect(calls).toHaveLength(1);
    expect(saver.unsaved).toEqual({ body: "x" });
  });

  it("explains errors in plain words", () => {
    expect(describeSaveError(new TypeError("Failed to fetch")).message).toMatch(/Couldn.t reach Personal OS/);
    expect(describeSaveError(new Err(422, "note body is too large")).message).toMatch(/2 MB/);
    expect(describeSaveError(new Err(409)).conflict).toBe(true);
  });
});
