import { beforeEach, expect, it, vi } from "vitest";

const shown = vi.hoisted(() => [] as { text: string; options?: { action?: { label: string; onClick: () => void } } }[]);
vi.mock("sonner", () => ({ toast: { error: (text: string, options?: object) => void shown.push({ text, options }) } }));

import { ApiError } from "./api";
import { tryUndo, undoEach, worthAnotherTry } from "./tryUndo";

const settled = () => new Promise((r) => setTimeout(r));
beforeEach(() => void (shown.length = 0));

it("a failed Undo is offered again until it works", async () => {
  let fail = 2;
  const run = vi.fn(() => (fail-- > 0 ? Promise.reject(new TypeError("Failed to fetch")) : Promise.resolve()));
  tryUndo(run);
  await settled();
  expect(shown[0]!.options!.action!.label).toBe("Try again");
  shown[0]!.options!.action!.onClick();
  await settled();
  shown[1]!.options!.action!.onClick();
  await settled();
  expect(run).toHaveBeenCalledTimes(3);
  expect(shown).toHaveLength(2);
});

it("what the app refused is only said", async () => {
  tryUndo(() => Promise.reject(new ApiError(409, "changed since")), "Could not restore");
  await settled();
  expect(shown[0]).toMatchObject({ text: "Could not restore: changed since" });
  expect(shown[0]!.options?.action).toBeUndefined();
  expect([400, 404, 409, 410, 500, 507, 423].map((s) => worthAnotherTry(new ApiError(s, "x")))).toEqual([false, false, false, false, true, true, true]);
});

it("of several things only the failed ones are tried again", async () => {
  const done: number[] = [];
  let broken = true;
  const run = (n: number) => (n === 2 && broken ? Promise.reject(new Error("no")) : (done.push(n), Promise.resolve()));
  undoEach([1, 2, 3], run, () => undefined, (n) => `${n} failed`);
  await settled();
  expect(shown[0]!.text).toBe("1 failed");
  broken = false;
  shown[0]!.options!.action!.onClick();
  await settled();
  expect(done).toEqual([1, 3, 2]);
});
