// A step whose answer is lost is asked for again; "nothing was done" is only said when that is known.
import { describe, expect, it, vi } from "vitest";
import { ApiError } from "./api";
import { UnclearError, untilAnswered } from "./noteContent";

const run = (answers: unknown[]) => {
  const send = vi.fn(async () => {
    const a = answers.shift();
    if (a instanceof Error) throw a;
    return a;
  });
  const waiting = vi.fn();
  return { send, waiting, result: untilAnswered(send, waiting, async () => undefined) };
};
const net = () => new TypeError("Failed to fetch");

describe("untilAnswered", () => {
  it("goes on until the app answers", async () => {
    const r = run([net(), new ApiError(502, "bad gateway"), net(), "done"]);
    expect(await r.result).toBe("done");
    expect(r.send).toHaveBeenCalledTimes(4);
    expect(r.waiting).toHaveBeenCalledTimes(1);
  });
  it("passes a refusal on: nothing was done", async () => {
    await expect(run([new ApiError(409, "changed")]).result).rejects.toThrow("changed");
    await expect(run([net(), new ApiError(409, "changed")]).result).rejects.toThrow("changed");
  });
  it("says that it does not know when the app keeps failing, or refuses at the door after a lost answer", async () => {
    await expect(run([500, 500, 500, 500].map((n) => new ApiError(n, "x"))).result).rejects.toBeInstanceOf(UnclearError);
    await expect(run([net(), new ApiError(401, "expired")]).result).rejects.toBeInstanceOf(UnclearError);
  });
});
