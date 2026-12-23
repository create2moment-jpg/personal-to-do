import { describe, expect, it } from "vitest";
import type { BoardItem } from "./board";
import { itemAt, zoomView } from "./slideZoom";

const item = (id: string, kind: string, x: number, z = 0): BoardItem => ({ id, kind: kind as BoardItem["kind"], x, y: 0, w: 100, h: 80, z, text: "", color: null, style: {}, ref_type: null, ref_id: null, from_id: null, to_id: null });
const slide = { x: 0, y: -10, w: 400, h: 300, id: "f" };

describe("zoom while presenting", () => {
  it("means the item on top at the point, never a frame, an arrow, or what has not come yet", () => {
    const items = [item("frame", "frame", 0, 9), item("under", "shape", 0, 1), item("top", "sticky", 50, 2), item("arrow", "connector", 0, 5), item("outside", "shape", 900, 7)];
    expect(itemAt(items, new Set(), slide, 60, 10)?.id).toBe("top");
    expect(itemAt(items, new Set(["top"]), slide, 60, 10)?.id).toBe("under");
    expect(itemAt(items, new Set(), slide, 300, 10)).toBeNull();
    expect(itemAt(items, new Set(), slide, 950, 10)).toBeNull();
  });
  it("goes near, but not further than the board zooms", () => {
    const screen = { w: 1600, h: 900 };
    const whole = zoomView(slide, slide, screen).zoom;
    const near = zoomView({ x: 0, y: 0, w: 10, h: 8 }, { x: 0, y: 0, w: 1600, h: 900 }, screen);
    expect(near.zoom).toBeLessThanOrEqual(4);
    expect(whole).toBeGreaterThan(1);
    const v = zoomView({ x: 100, y: 100, w: 200, h: 100 }, { x: 0, y: 0, w: 1600, h: 900 }, screen);
    expect(200 * v.zoom + v.x).toBeCloseTo(screen.w / 2, 0);
  });
});
