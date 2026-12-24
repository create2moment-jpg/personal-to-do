// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adopt, type Changes, NoteSaver, readOutbox, saverFor, tabId } from "./noteSaver";
import { copyKey, keepUntilStored, retryKeeping } from "./recoveryCopy";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn(), warning: vi.fn(), success: vi.fn(), dismiss: vi.fn() }) }));

class Err extends Error {
  status: number | undefined;
  constructor(status: number | undefined) {
    super("x");
    this.status = status;
  }
}

beforeEach(() => {
  vi.useFakeTimers();
  localStorage.clear();
  tabId();
});
afterEach(() => vi.useRealTimers());

describe("a copy the server refuses", () => {
  it("is not retried on its own forever (cycle 8, M8-1), and 'Retry now' still tries again", async () => {
    let tries = 0;
    void keepUntilStored({
      id: "refused",
      scope: "s",
      create: async () => {
        tries++;
        throw new Err(422);
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(tries).toBe(1);
    retryKeeping("s");
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toBe(2);
  });
  it("a busy or unreachable server still is", async () => {
    let tries = 0;
    void keepUntilStored({
      id: "busy",
      scope: "s2",
      create: async () => {
        tries++;
        throw new Err(503);
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tries).toBe(2);
  });
});

describe("a copy that has to be stored", () => {
  it("is tried again, with the text kept, until it is stored", async () => {
    let tries = 0;
    const done = keepUntilStored({
      id: "j1",
      scope: "s",
      create: async () => {
        if (++tries < 3) throw new Err(undefined);
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toBe(1);
    await vi.advanceTimersByTimeAsync(2000);
    expect(tries).toBe(2);
    await vi.advanceTimersByTimeAsync(5000);
    expect(tries).toBe(3);
    await expect(done).resolves.toBe(true);
  });

  it("retries at once when asked (the browser is back online, or the person pressed Retry)", async () => {
    let up = false;
    let tries = 0;
    const done = keepUntilStored({
      id: "j2",
      scope: "s",
      create: async () => {
        tries++;
        if (!up) throw new Err(undefined);
      },
    });
    await vi.advanceTimersByTimeAsync(0);
    up = true;
    retryKeeping("s");
    await vi.advanceTimersByTimeAsync(0);
    expect(tries).toBe(2);
    await expect(done).resolves.toBe(true);
  });

  it("starting the same job twice does not make two copies", async () => {
    let made = 0;
    const job = { id: "j3", scope: "s", create: async () => void made++ };
    await Promise.all([keepUntilStored(job), keepUntilStored(job)]);
    expect(made).toBe(1);
  });
});

describe("a note closed while it is in conflict", () => {
  const make = () => {
    let rev = 0;
    return saverFor<{ rev: number }>(
      "closed-note",
      () =>
        new NoteSaver<{ rev: number }>("closed-note", {
          send: async () => {
            throw new Err(409);
          },
          onSaved: () => void rev++,
        }),
    );
  };

  it("keeps its text and outbox entry until the rescue copy is stored, and retries a copy that failed", async () => {
    const saver = make();
    saver.setRev({ rev: 1, body: "base" });
    saver.queue({ body: "base TYPED" });
    await saver.flush();
    expect(saver.state).toBe("conflict");
    let tries = 0;
    const copies: Changes[] = [];
    adopt(saver, async (unsaved) => {
      if (++tries === 1) throw new Err(undefined); // the network blip
      copies.push(unsaved);
    });
    await vi.advanceTimersByTimeAsync(0);
    expect(copies).toEqual([]);
    expect(readOutbox("closed-note")?.pending.body).toBe("base TYPED"); // still in storage: nothing was discarded
    expect(saver.unsaved.body).toBe("base TYPED");
    await vi.advanceTimersByTimeAsync(2100);
    expect(copies).toEqual([{ body: "base TYPED" }]);
    expect(readOutbox("closed-note")).toBeNull(); // only now is the entry let go
    expect(saver.unsaved).toEqual({});
  });
});

describe("copyKey", () => {
  it("is the same for the same text and differs for another scope or text", () => {
    expect(copyKey("a", "t", "body")).toBe(copyKey("a", "t", "body"));
    expect(copyKey("a", "t", "body")).not.toBe(copyKey("a", "t", "body2"));
    expect(copyKey("a", "t", "body")).not.toBe(copyKey("b", "t", "body"));
    expect(copyKey("a", "t", "body").length).toBeGreaterThanOrEqual(8);
    expect(copyKey("a".repeat(500), "x".repeat(5000)).length).toBeLessThanOrEqual(80);
  });
});
