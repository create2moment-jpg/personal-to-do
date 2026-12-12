import { describe, expect, it } from "vitest";
import { fallKind, frontCount, particles } from "./seasonFx";

describe("fallKind", () => {
  it("snow in both winters, petals, leaves, and fireflies only on summer nights", () => {
    expect(fallKind("winter", false)).toBe("snow");
    expect(fallKind("winter-festive", true)).toBe("snow");
    expect(fallKind("spring", false)).toBe("petal");
    expect(fallKind("autumn", true)).toBe("leaf");
    expect(fallKind("summer", false)).toBeNull();
    expect(fallKind("summer", true)).toBe("firefly");
  });
});

describe("particles", () => {
  it("uses 40-60 snowflakes at full, fewer at subtle, none when off, over three layers", () => {
    const full = particles("snow", "full");
    expect(full.length).toBeGreaterThanOrEqual(40);
    expect(full.length).toBeLessThanOrEqual(60);
    expect(new Set(full.map((p) => p.layer))).toEqual(new Set([1, 2, 3]));
    expect(particles("snow", "subtle").length).toBeLessThan(full.length / 2);
    expect(particles("snow", "off")).toEqual([]);
  });
  it("is the same on every call and gives far flakes smaller and slower than near ones", () => {
    expect(particles("snow", "full")).toEqual(particles("snow", "full"));
    const p = particles("snow", "full");
    const far = p.find((x) => x.layer === 1)!;
    const near = p.find((x) => x.layer === 3)!;
    expect(far.size).toBeLessThan(near.size);
    expect(far.dur).toBeGreaterThan(near.dur);
  });
});

describe("snow in front of the content", () => {
  it("counts about 45 flakes at 1440x900, scaled by area and capped at 70", () => {
    expect(frontCount(1440, 900)).toBe(45);
    expect(frontCount(3840, 2160)).toBe(70);
    expect(frontCount(1920, 1080)).toBe(70);
    expect(frontCount(390, 800)).toBe(24);
  });
  it("keeps the flakes small: the near layer is at most 0.55rem (7.7px at 14px)", () => {
    const p = particles("snow", "full", { front: true, count: 70 });
    expect(p.length).toBe(70);
    expect(Math.max(...p.map((x) => x.size))).toBeLessThanOrEqual(7.7);
  });
});
