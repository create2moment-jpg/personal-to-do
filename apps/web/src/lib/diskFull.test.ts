import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { toast } from "sonner";
import { lookForDiskFull, quietWhileFull } from "./diskFull";

const full = () => new Response(JSON.stringify({ detail: "The disk is full.", help: "Free some.", error: "DiskFull" }), { status: 507 });

describe("a full disk says it once", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  const setup = () => {
    const error = vi.fn(() => 1);
    const dismiss = vi.fn();
    const t = { error, dismiss } as unknown as typeof toast;
    quietWhileFull(t);
    return { t, error, dismiss };
  };

  it("holds back the error of the action, and no other", () => {
    const { t, error } = setup();
    vi.advanceTimersByTime(60_000);
    lookForDiskFull(new Response("", { status: 500 }));
    t.error("before");
    expect(error).toHaveBeenCalledTimes(1);
    lookForDiskFull(full());
    t.error("Could not save", { description: "The disk is full." });
    expect(error).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(5000);
    t.error("This picture is too big"); // something else, later
    expect(error).toHaveBeenCalledTimes(2);
  });

  it("keeps a message that holds a text, and ends a “Saving…” it would have replaced", () => {
    const { t, error, dismiss } = setup();
    lookForDiskFull(full());
    t.error("Not saved: “Milk”", { action: { label: "Try again", onClick: () => undefined } });
    expect(error).toHaveBeenCalledTimes(1);
    t.error("Could not save", { id: "saving" });
    expect(error).toHaveBeenCalledTimes(1);
    expect(dismiss).toHaveBeenCalledWith("saving");
  });

  it("leaves the answer readable for the one who asked", async () => {
    const res = full();
    lookForDiskFull(res);
    expect(((await res.json()) as { detail: string }).detail).toBe("The disk is full.");
  });
});
