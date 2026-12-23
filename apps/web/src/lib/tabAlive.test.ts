import { expect, it } from "vitest";
import { tabAlive } from "./boardSync";

it("without browser locks a window counts as open for 150 seconds after its last sign", async () => {
  const at = 1_000_000;
  const store = { getItem: () => String(at), setItem: () => undefined, removeItem: () => undefined } as unknown as Storage;
  expect(await tabAlive("t", at + 149_000, store)).toBe(true);
  expect(await tabAlive("t", at + 151_000, store)).toBe(false);
});
