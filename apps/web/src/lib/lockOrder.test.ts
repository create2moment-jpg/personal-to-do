import { expect, it } from "vitest";
import { askInOrder, lockClock, lockWasClosed, lockWasOpen, stillCounts } from "./lockOrder";

/** A question whose answers are given by hand, one after the other. */
function byHand() {
  const waiting: ((unlocked: boolean) => void)[] = [];
  const ask = () => new Promise<{ unlocked: boolean }>((ok) => waiting.push((unlocked) => ok({ unlocked })));
  const answer = async (unlocked: boolean) => {
    waiting.shift()!(unlocked);
    await new Promise((r) => setTimeout(r));
  };
  return { ask, answer, open: () => waiting.length };
}

it("an answer asked for before the unlock is asked for again", async () => {
  const h = byHand();
  const got = askInOrder(h.ask);
  lockWasOpen();
  await h.answer(false); // late
  expect(h.open()).toBe(1);
  await h.answer(true);
  expect((await got).unlocked).toBe(true);
});

it("the other way round: open from before the lock was closed", async () => {
  const h = byHand();
  const got = askInOrder(h.ask);
  lockWasClosed();
  await h.answer(true);
  await h.answer(false);
  expect((await got).unlocked).toBe(false);
});

it("closed again after the unlock counts at once, and so does an answer that agrees with what is known", async () => {
  lockWasOpen();
  const h = byHand();
  const got = askInOrder(h.ask);
  await h.answer(false);
  const s = await got;
  expect(s.unlocked).toBe(false);
  lockWasClosed(); // said to every window: it must not make this answer an old one
  expect(stillCounts(s)).toBe(true);
});

it("a board read says how it was when the read was asked for, not when it came", async () => {
  const asked = lockClock();
  const s = await askInOrder(async () => ({ unlocked: false })); // closed while the board was on its way
  lockWasOpen(asked);
  expect(stillCounts(s)).toBe(true);
  lockWasOpen();
  expect(stillCounts(s)).toBe(false);
});
