// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import type { BoardItem } from "./board";
import { checkHeldEdits, hasHeldEdits, holdEdits, isHeld, onHeldReleased, takeHeldEdits, type HeldEdits } from "./boardHeld";
import type { Outbox } from "./boardSync";
import { announceUnlocked } from "./lock";
import { hasUnsavedWork } from "./unsaved";

const item = (text: string) => ({ id: "a", kind: "sticky", text }) as unknown as BoardItem;
const box = (text: string): Outbox => ({ v: 2, at: 1, up: [{ item: item(text), base: null }], del: [] });
const edits = (get: () => Outbox | null, extra: Partial<HeldEdits> = {}): HeldEdits => ({ box: get, meta: null, items: () => [], adopted: [], retry: () => undefined, stop: () => undefined, ...extra });
const asks = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("unsaved changes of a locked board that was left", () => {
  it("wait for the board to be opened again, and closing the page asks until then", () => {
    const stop = vi.fn();
    holdEdits("b1", edits(() => box("typed"), { stop }));
    expect([isHeld("b1"), hasUnsavedWork(), asks()]).toEqual([true, true, true]);
    expect(takeHeldEdits("b1")?.box.up[0]?.item.text).toBe("typed");
    expect(stop).toHaveBeenCalledOnce(); // the closed screen does not send them a second time
    expect([hasHeldEdits(), hasUnsavedWork(), asks()]).toEqual([false, false, false]);
    expect(takeHeldEdits("b1")).toBeNull();
  });
  it("are read when needed, so a save that lands later empties them", () => {
    let now: Outbox | null = box("typed");
    const released = vi.fn();
    const off = onHeldReleased(released);
    holdEdits("b1", edits(() => now));
    checkHeldEdits("b1");
    expect(released).not.toHaveBeenCalled();
    now = null;
    expect(asks()).toBe(false);
    checkHeldEdits("b1");
    expect(released).toHaveBeenCalledWith("b1");
    off();
  });
  it("nothing unsaved is nothing to hold", () => {
    holdEdits("b1", edits(() => ({ v: 2, at: 1, up: [], del: [] })));
    expect(isHeld("b1")).toBe(false);
  });
  it("are sent again as soon as the lock opens anywhere in the app", () => {
    const retry = vi.fn();
    holdEdits("b1", edits(() => box("typed"), { retry }));
    announceUnlocked();
    expect(retry).toHaveBeenCalledOnce();
    takeHeldEdits("b1");
  });
});
