import { describe, expect, it } from "vitest";
import { hemisphereFromZone, resolveHemisphere, resolveSeason, seasonFor, seasonInfo, type Day, type Hemisphere } from "./season";

const d = (year: number, month: number, day: number): Day => ({ year, month, day });
const north = (m: number, day: number, y = 2026) => seasonFor(d(y, m, day), "north");
const south = (m: number, day: number, y = 2026) => seasonFor(d(y, m, day), "south");

describe("seasonFor, northern hemisphere", () => {
  it("starts the festive winter on 1 December and ends it on 6 January", () => {
    expect(north(11, 30)).toBe("autumn");
    expect(north(12, 1)).toBe("winter-festive");
    expect(north(12, 31)).toBe("winter-festive");
    expect(north(1, 1)).toBe("winter-festive");
    expect(north(1, 6)).toBe("winter-festive");
    expect(north(1, 7)).toBe("winter");
  });

  it("keeps plain winter to the end of February, leap years included", () => {
    expect(north(2, 28, 2026)).toBe("winter");
    expect(north(2, 29, 2028)).toBe("winter");
    expect(north(3, 1)).toBe("spring");
  });

  it("runs spring to May, summer to August, autumn to November", () => {
    expect(north(5, 31)).toBe("spring");
    expect(north(6, 1)).toBe("summer");
    expect(north(8, 31)).toBe("summer");
    expect(north(9, 1)).toBe("autumn");
    expect(north(11, 30)).toBe("autumn");
  });
});

describe("seasonFor, southern hemisphere", () => {
  it("is six months apart and never festive", () => {
    expect(south(12, 1)).toBe("summer");
    expect(south(12, 25)).toBe("summer");
    expect(south(1, 3)).toBe("summer");
    expect(south(1, 7)).toBe("summer");
    expect(south(2, 28)).toBe("summer");
    expect(south(3, 1)).toBe("autumn");
    expect(south(5, 31)).toBe("autumn");
    expect(south(6, 1)).toBe("winter");
    expect(south(8, 31)).toBe("winter");
    expect(south(9, 1)).toBe("spring");
    expect(south(11, 30)).toBe("spring");
  });
});

describe("hemisphereFromZone", () => {
  it("reads the southern zones", () => {
    for (const z of ["Australia/Sydney", "Australia/Perth", "Pacific/Auckland", "America/Sao_Paulo", "America/Argentina/Buenos_Aires", "Africa/Johannesburg", "America/Santiago"]) {
      expect(hemisphereFromZone(z)).toBe("south");
    }
  });
  it("defaults to north for everything else, empty and unknown", () => {
    for (const z of ["Europe/London", "America/New_York", "Asia/Tokyo", "Africa/Cairo", "America/Bogota", "", undefined, null, "Mars/Olympus"]) {
      expect(hemisphereFromZone(z as string | undefined)).toBe("north");
    }
  });
  it("lets the choice override the zone", () => {
    expect(resolveHemisphere("north", "Australia/Sydney")).toBe("north");
    expect(resolveHemisphere("south", "Europe/Paris")).toBe("south");
    expect(resolveHemisphere("auto", "Australia/Sydney")).toBe("south");
  });
});

describe("seasonInfo", () => {
  it("says until when the season lasts", () => {
    expect(seasonInfo(d(2026, 12, 12), "north")).toEqual({ theme: "winter-festive", label: "Winter festive", until: "6 Jan" });
    expect(seasonInfo(d(2026, 1, 20), "north")).toMatchObject({ theme: "winter", until: "28 Feb" });
    expect(seasonInfo(d(2026, 12, 20), "south")).toMatchObject({ theme: "summer", until: "28 Feb" });
    expect(seasonInfo(d(2028, 1, 20), "north")).toMatchObject({ theme: "winter", until: "29 Feb" });
    expect(seasonInfo(d(2026, 4, 2), "north")).toMatchObject({ theme: "spring", until: "31 May" });
    expect(seasonInfo(d(2026, 4, 2), "south")).toMatchObject({ theme: "autumn", until: "31 May" });
    expect(seasonInfo(d(2026, 11, 30), "north")).toMatchObject({ theme: "autumn", until: "30 Nov" });
  });
  it("wraps the year for winter that starts in December", () => {
    expect(seasonInfo(d(2026, 6, 1), "south")).toMatchObject({ theme: "winter", until: "31 Aug" });
  });
});

describe("resolveSeason", () => {
  const hs: Hemisphere = "north";
  it("is off, automatic or fixed", () => {
    expect(resolveSeason("off", d(2026, 12, 12), hs)).toBeNull();
    expect(resolveSeason("auto", d(2026, 12, 12), hs)).toBe("winter-festive");
    expect(resolveSeason("autumn", d(2026, 12, 12), hs)).toBe("autumn");
  });
});
