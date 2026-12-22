import { expect, it } from "vitest";
import { pagesFor, rowForKey, scrollToRow, visibleRange } from "./virtual";

it("draws only what is on screen, plus some spare rows", () => {
  expect(visibleRange(0, 900, 90, 5000)).toEqual({ from: 0, to: 18 });
  expect(visibleRange(90_000, 900, 90, 5000)).toEqual({ from: 992, to: 1018 });
  expect(visibleRange(450_000, 900, 90, 5000).to).toBe(5000);
  expect(visibleRange(99_999, 900, 90, 3)).toEqual({ from: 2, to: 3 }); // the list became shorter while scrolled down
  expect(visibleRange(0, 900, 90, 0)).toEqual({ from: 0, to: 0 });
});
it("asks only for the pages those rows are on", () => {
  expect(pagesFor({ from: 0, to: 18 }, 100)).toEqual([0]);
  expect(pagesFor({ from: 95, to: 201 }, 100)).toEqual([0, 1, 2]);
  expect(pagesFor({ from: 0, to: 100 }, 100)).toEqual([0]);
  expect(pagesFor({ from: 0, to: 0 }, 100)).toEqual([0]);
});
it("keys move within the list and stop at its ends", () => {
  expect(rowForKey("ArrowDown", 0, 3, 5)).toBe(1);
  expect(rowForKey("ArrowDown", 2, 3, 5)).toBe(2);
  expect(rowForKey("PageUp", 3, 30, 5)).toBe(0);
  expect(rowForKey("End", 3, 30, 5)).toBe(29);
  expect(rowForKey("a", 3, 30, 5)).toBeNull();
  expect(rowForKey("End", 0, 0, 5)).toBeNull();
});
it("scrolls no further than needed", () => {
  expect(scrollToRow(2, 0, 900, 90)).toBeNull();
  expect(scrollToRow(10, 0, 900, 90)).toBe(90);
  expect(scrollToRow(3, 900, 900, 90)).toBe(270);
});
