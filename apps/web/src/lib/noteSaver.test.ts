import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Changes, describeSaveError, followServer, NoteSaver, type SendOptions } from "./noteSaver";
import { RESTORED_MESSAGE } from "./restoreGuard";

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
  saver.setRev({ rev: 0 });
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
    saver.setRev({ rev: 7 });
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
    // any other refusal is said out loud and never retried by itself (it would be refused again)
    const refused = describeSaveError(new Err(422, "String should have at most 300 characters"));
    expect(refused.retry).toBe(false);
    expect(refused.message).toMatch(/refused.*at most 300 characters.*kept here/);
    expect(describeSaveError(new Err(409)).conflict).toBe(true);
  });

  it("a bare 'save a version' never moves the revision the next save is based on", async () => {
    const calls: { changes: Changes; opts: SendOptions }[] = [];
    const saver = new NoteSaver<{ rev: number }>("n1", {
      send: async (changes, opts) => {
        calls.push({ changes, opts });
        return { rev: Object.keys(changes).length ? 5 : 99 }; // a snapshot answer that (wrongly) looks newer
      },
      onSaved: () => undefined,
    });
    saver.setRev({ rev: 4 });
    saver.queue({ body: "mine" });
    await saver.snapshot();
    expect(saver.revision).toBe(5);
    expect(calls.at(-1)!.opts).toMatchObject({ baseRev: 5, snapshot: true });
  });

  it("Cmd+S on a stale revision is a conflict, like any other save", async () => {
    const { saver } = setup([undefined as never, () => new Err(409)]);
    saver.queue({ body: "x" });
    expect(await saver.snapshot()).toBe(false); // the bare snapshot was refused with a 409
    expect(saver.state).toBe("conflict");
  });

  it("a note deleted elsewhere: the text is kept, nothing is retried, resume saves it on top of the restored note", async () => {
    const { saver, calls } = setup([() => new Err(404, "note not found")]);
    saver.queue({ body: "typed after deletion" });
    await vi.advanceTimersByTimeAsync(700);
    expect(saver.state).toBe("deleted");
    expect(saver.message).toMatch(/deleted elsewhere/);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(calls).toHaveLength(1); // no retry loop
    saver.queue({ body: "typed after deletion, more" });
    await vi.advanceTimersByTimeAsync(5000);
    expect(calls).toHaveLength(1); // typing on does not hammer the server either
    expect(saver.unsaved).toEqual({ body: "typed after deletion, more" });
    await saver.resume(7);
    expect(saver.state).toBe("saved");
    expect(calls.at(-1)).toMatchObject({ changes: { body: "typed after deletion, more" }, opts: { baseRev: 7 } });
  });

  it("describes a 404 as deleted elsewhere (not a developer string)", () => {
    const why = describeSaveError(new Err(404, "note '8333…' not found"));
    expect(why.deleted).toBe(true);
    expect(why.retry).toBe(false);
    expect(why.message).not.toMatch(/8333/);
  });

  it("follows the server only for a NEWER revision and when nothing is unsaved", () => {
    const idle = { revision: 5, idle: true };
    expect(followServer(6, idle, false)).toBe(true);
    expect(followServer(5, idle, false)).toBe(false); // our own save coming back
    expect(followServer(4, idle, false)).toBe(false); // a slow answer carrying older text
    expect(followServer(6, { revision: 5, idle: false }, false)).toBe(false); // unsaved typing
    expect(followServer(6, idle, true)).toBe(false); // a title being typed
    expect(followServer(6, { revision: null, idle: true }, false)).toBe(false);
  });
});

describe("what the editor must show", () => {
  it("is the typed text, then the text being sent, then nothing once it is stored (the field shows what the saver holds)", async () => {
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const { saver } = setup([() => void gate]);
    saver.setRev({ rev: 0, body: "Base." });
    expect(saver.unconfirmedBody).toBeUndefined();
    saver.queue({ body: "Base. restored" });
    expect(saver.unconfirmedBody).toBe("Base. restored"); // typed, waiting
    const run = saver.flush();
    await Promise.resolve();
    expect(saver.unsaved.body).toBeUndefined(); // already on its way: not "unsaved" any more…
    expect(saver.unconfirmedBody).toBe("Base. restored"); // …but the field must still show it
    expect(saver.knownBody).toBe("Base.");
    release();
    await run;
    expect(saver.unconfirmedBody).toBeUndefined();
    expect(saver.knownBody).toBe("Base. restored"); // what was stored
  });
});

describe("why a version is kept", () => {
  it("a deliberate save and the snapshot before a change go to the server with their reason", async () => {
    const { saver, calls } = setup();
    saver.queue({ body: "x" });
    await saver.snapshot();
    await saver.snapshot("before raw delete");
    expect(calls.filter((c) => c.opts.snapshot).map((c) => c.opts.reason)).toEqual(["saved", "before raw delete"]);
    saver.armSnapshot("before restore");
    saver.queue({ body: "y" });
    await saver.flush();
    expect(calls.at(-2)!.opts).toMatchObject({ snapshot: true, reason: "before restore" });
  });
});

describe("a sealed note (locked, the lock closed) comes without its text", () => {
  it("is never the base of a save", async () => {
    const { saver, calls } = setup();
    saver.setRev({ rev: 0, body: "Kept." });
    saver.setRev({ rev: 5, body: "", sealed: true });
    expect([saver.revision, saver.knownBody]).toEqual([0, "Kept."]);
    saver.queue({ body: "Kept, and typed" });
    await saver.flush();
    expect(calls.map((c) => c.opts.baseRev)).toEqual([0]);
  });

  it("is not taken for the stored text, and no link change is read from it", async () => {
    const followed = vi.fn(() => "x");
    const saver = new NoteSaver<{ rev: number }>("n1", {
      send: () => Promise.reject(new Err(409)),
      onSaved: () => undefined,
      stored: async () => ({ rev: 3, body: "", sealed: true }),
    });
    saver.follower = followed;
    saver.setRev({ rev: 0, body: "Kept." });
    saver.queue({ body: "" }); // all of it deleted: not stored just because the sealed note looks empty
    expect(await saver.flush()).toBe(false);
    expect([saver.state, saver.unsaved.body, followed.mock.calls.length]).toEqual(["conflict", "", 0]);
  });
});

describe("after the data was restored elsewhere", () => {
  it("says so, does not try again by itself, and keeps what was typed", async () => {
    const why = describeSaveError(new Error(RESTORED_MESSAGE));
    expect(why.message).toMatch(/restored/i);
    expect(why.message).toMatch(/reload/i);
    expect(why.message).not.toMatch(/reach/);
    expect(why.retry).toBe(false);
    const { saver, calls } = setup([() => new Error(RESTORED_MESSAGE) as never]);
    saver.queue({ body: "typed" });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(calls).toHaveLength(1);
    expect(saver.state).toBe("error");
    expect(saver.unsaved.body).toBe("typed");
  });
});
