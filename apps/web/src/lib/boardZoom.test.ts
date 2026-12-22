import { describe, expect, it } from "vitest";
import { easeZoom, MAX_ZOOM, MIN_ZOOM, movePinch, startPinch, wheelZoom, zoomAround, type ViewPort } from "./boardZoom";

const world = (v: ViewPort, px: number, py: number) => [(px - v.x) / v.zoom, (py - v.y) / v.zoom];
const near = (a: number[], b: number[]) => a.forEach((n, i) => expect(n).toBeCloseTo(b[i]!, 6));

describe("board zoom", () => {
  it("keeps the point under the pointer in place, within the limits", () => {
    const v = { x: 120, y: -40, zoom: 0.7 };
    for (const z of [0.2, 1, 3.3, 99, 0.0001]) {
      const n = zoomAround(v, z, 333, 210);
      near(world(n, 333, 210), world(v, 333, 210));
      expect(n.zoom).toBeGreaterThanOrEqual(MIN_ZOOM);
      expect(n.zoom).toBeLessThanOrEqual(MAX_ZOOM);
    }
  });
  it("follows the size of a trackpad pinch: many small events add up to the same zoom as one", () => {
    const small = Array.from({ length: 20 }, () => wheelZoom(-2, 0).factor).reduce((a, b) => a * b, 1);
    const larger = Array.from({ length: 4 }, () => wheelZoom(-10, 0).factor).reduce((a, b) => a * b, 1);
    expect(small).toBeCloseTo(larger, 9);
    expect(wheelZoom(-0.5, 0).factor).toBeLessThan(wheelZoom(-5, 0).factor);
    expect(wheelZoom(3, 0).factor * wheelZoom(-3, 0).factor).toBeCloseTo(1, 9);
  });
  it("turns a mouse wheel notch into one even step, whatever the size the system reports", () => {
    for (const [d, mode] of [[-120, 0], [-100, 0], [-53, 0], [-3, 1], [-1, 2]] as const) expect(wheelZoom(d, mode)).toEqual({ factor: 1.1, notch: true });
    expect(wheelZoom(120, 0).factor).toBeCloseTo(1 / 1.1, 9);
    expect(wheelZoom(0, 0).factor).toBe(1);
  });
  it("two fingers move and zoom the board: what is under them stays under them", () => {
    const v = { x: 10, y: 20, zoom: 1 };
    const p = startPinch(v, { x: 100, y: 100 }, { x: 200, y: 100 });
    const n = movePinch(p, { x: 150, y: 180 }, { x: 350, y: 180 });
    expect(n.zoom).toBeCloseTo(2, 9);
    near(world(n, 150, 180), world(v, 100, 100));
    near(world(n, 350, 180), world(v, 200, 100));
    expect(movePinch(p, { x: 100, y: 100 }, { x: 200, y: 100 })).toEqual(v);
  });
  it("eases from one zoom to another around the same point and ends exactly there", () => {
    const v = { x: 0, y: 0, zoom: 1 };
    expect(easeZoom(v, 2, 50, 50, 0).zoom).toBe(1);
    expect(easeZoom(v, 2, 50, 50, 1)).toEqual(zoomAround(v, 2, 50, 50));
    const half = easeZoom(v, 2, 50, 50, 0.5);
    expect(half.zoom).toBeGreaterThan(1.4);
    near(world(half, 50, 50), world(v, 50, 50));
  });
});
