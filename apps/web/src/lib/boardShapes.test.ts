import { describe, expect, it } from "vitest";
import { type BoardItem, fitItemText, growToFit, textSpec, toSvg } from "./board";
import { arrowShape, newArrow } from "./boardArrows";
import { iconWords, loadIcons, iconSvg, searchIcons } from "./boardIcons";
import { boardDeck } from "./boardPptx";
import { iconPlace, MORE_SHAPES, outlinePaths, rayPoint, sidePoint, textRoom } from "./boardShapes";

const item = (style: BoardItem["style"], over: Partial<BoardItem> = {}): BoardItem => ({ id: "a", kind: "shape", x: 100, y: 100, w: 160, h: 120, z: 0, text: "Orders", color: "white", style, ref_type: null, ref_id: null, from_id: null, to_id: null, ...over });

describe("more shapes", () => {
  it.each(MORE_SHAPES.map(([id]) => id))("%s: outline, docking and words stay inside the box", (shape) => {
    const b = { x: 100, y: 100, w: 160, h: 120 };
    expect(outlinePaths(shape, b.w, b.h).d).not.toMatch(/NaN|undefined/);
    for (const side of ["l", "r", "u", "d"] as const) {
      const p = sidePoint(b, shape, side, side === "l" || side === "r" ? 160 : 180);
      expect(p.x).toBeGreaterThanOrEqual(b.x - 1);
      expect(p.x).toBeLessThanOrEqual(b.x + b.w + 1);
      expect(p.y).toBeGreaterThanOrEqual(b.y - 1);
      expect(p.y).toBeLessThanOrEqual(b.y + b.h + 1);
    }
    const r = rayPoint(b, shape, 1000, 160);
    expect(r.x).toBeGreaterThan(b.x + b.w / 2);
    expect(r.x).toBeLessThanOrEqual(b.x + b.w + 8);
    const room = textRoom(item({ shape }))!;
    expect(room.x).toBeGreaterThanOrEqual(0);
    expect(room.y).toBeGreaterThanOrEqual(0);
    expect(room.x + room.w).toBeLessThanOrEqual(160);
    expect(room.y + room.h).toBeLessThanOrEqual(120.01);
    expect(toSvg([item({ shape })], {}, "t")).toContain("<path d=");
  });

  it("an arrow ends on the outline, not on the box", () => {
    const a = item({ shape: "triangle" });
    const b = item({ shape: "rect" }, { id: "b", x: 500 });
    const c = newArrow("a", "b", 1);
    const s = arrowShape(c, new Map([a, b].map((i) => [i.id, i])))!;
    expect(s.from.x).toBeGreaterThan(180);
    expect(s.from.x).toBeLessThan(230); // half way up a triangle is well inside its box
  });

  it("rectangle, ellipse and diamond are as they were", () => {
    for (const shape of ["rect", "ellipse", "diamond"] as const) expect(textRoom(item({ shape }))).toBeNull();
    expect(textSpec(item({ shape: "rect" })).w).toBe(141);
  });

  it("grows until the words fit", () => {
    const small = item({ shape: "cylinder" }, { h: 60, text: "one two three four five six seven eight nine ten eleven twelve thirteen fourteen" });
    const g = growToFit(small)!;
    expect(fitItemText({ ...small, h: g.h }).more).toBe(false);
  });

  it("a shape of a newer version is a rectangle everywhere and keeps its name", () => {
    const odd = item({ shape: "starfish" as never });
    expect(toSvg([odd], {}, "t")).toContain('rx="8"');
    expect(boardDeck([odd], {}, "t").slides[0]!.items[0]).toMatchObject({ geom: "round" });
  });
});

describe("icons", () => {
  it("finds by everyday words, the last used first", async () => {
    await loadIcons();
    const { ICON_NODES } = await import("./boardIconSet");
    const find = (q: string, recent: string[] = []) => searchIcons(q, ICON_NODES.keys(), recent);
    expect(find("database")[0]).toBe("Database");
    expect(find("person").slice(0, 3)).toContain("User");
    expect(find("email")).toContain("Mail");
    expect(find("money")).toContain("Banknote");
    expect(find("user", ["UserCheck"])[0]).toBe("UserCheck");
    expect(find("zzzz")).toEqual([]);
    expect(find("").length).toBeGreaterThan(10);
    expect(iconWords("ArrowDownToLine")).toBe("arrow down to line");
    expect(iconSvg("Database", 0, 0, 24, "#000000")).toContain("<ellipse");
    expect(iconSvg("NoSuchIcon", 0, 0, 24, "#000000")).toBe("");
  });

  it("is drawn in the export, and goes to PowerPoint as a picture", async () => {
    await loadIcons();
    const alone = item({ shape: "icon", icon: "Database" }, { w: 80, h: 96 });
    const inside = item({ shape: "rect", icon: "User" }, { id: "b", x: 400 });
    expect(toSvg([alone, inside], {}, "t").match(/stroke-linecap/g)).toHaveLength(2);
    const items = boardDeck([alone, inside], {}, "t").slides[0]!.items;
    expect(items.filter((e) => e.type === "picture" && e.svg)).toHaveLength(2);
    const at = iconPlace(inside)!;
    expect(at.y + at.size).toBeLessThanOrEqual(textRoom(inside)!.y);
  });
});
