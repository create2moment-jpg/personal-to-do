import { describe, expect, it } from "vitest";
import { lanes } from "./lanes";

const of = (...s: [number, number][]) => lanes(s.map(([from, to]) => ({ from, to }))).map((l) => `${l.lane}/${l.of}`);

describe("lanes", () => {
  it("leaves spans alone that only touch", () => expect(of([0, 30], [30, 60])).toEqual(["0/1", "0/1"]));
  it("puts spans at the same time side by side", () => expect(of([0, 60], [0, 60], [90, 120])).toEqual(["0/2", "1/2", "0/1"]));
  it("uses a lane again in a chain, whatever the order", () => expect(of([50, 90], [0, 60], [60, 80])).toEqual(["1/2", "0/2", "0/2"]));
  it("counts three at once", () => expect(of([0, 90], [10, 80], [20, 70])).toEqual(["0/3", "1/3", "2/3"]));
  it("gives a span without length a lane", () => expect(of([10, 10], [10, 10])).toEqual(["0/2", "1/2"]));
});
