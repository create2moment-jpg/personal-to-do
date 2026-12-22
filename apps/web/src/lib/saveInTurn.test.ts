// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

const said: { message: string; retry: () => void }[] = [];
vi.mock("sonner", () => ({ toast: { error: (message: string, o?: { action: { onClick: () => void } }) => said.push({ message, retry: o?.action.onClick ?? (() => {}) }) } }));

import { saveInTurn } from "./saveInTurn";

const closing = () => {
  const e = new Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e);
  return e.defaultPrevented;
};

describe("saveInTurn", () => {
  it("saves in the order typed, and closing the tab asks only while something waits", async () => {
    const done: string[] = [];
    let open!: () => void;
    const slow = new Promise<void>((r) => (open = r));
    expect(closing()).toBe(false);
    const a = saveInTurn({ lane: "a", text: "one", save: () => slow.then(() => void done.push("one")) });
    const b = saveInTurn({ lane: "a", text: "two", save: async () => void done.push("two") });
    expect(closing()).toBe(true);
    open();
    await Promise.all([a, b]);
    expect(done).toEqual(["one", "two"]);
    expect(closing()).toBe(false);
  });

  it("puts a failed text back, and offers it again when there is no box to put it in", async () => {
    let tries = 0;
    const save = async () => ++tries > 2;
    let box = "";
    await saveInTurn({ lane: "b", text: "milk", save, putBack: () => ((box = "milk"), true) });
    expect(box).toBe("milk");
    expect(said).toHaveLength(0);
    await saveInTurn({ lane: "b", text: "bread", save, putBack: () => false });
    expect(said.at(-1)!.message).toBe("Not saved: “bread”");
    said.at(-1)!.retry();
    await vi.waitFor(() => expect(tries).toBe(3));
  });
});
