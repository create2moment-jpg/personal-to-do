import { describe, expect, it } from "vitest";
import { contrastRatio, readableOn } from "./contrast";

describe("readableOn", () => {
  it("picks dark text on light colours and white on dark ones, at 4.5:1 or better for the project palette", () => {
    for (const c of ["#6366f1", "#5b5ee6", "#0ea5e9", "#10b981", "#f59e0b", "#ef4444", "#d946ef", "#64748b"]) expect(contrastRatio(readableOn(c), c), c).toBeGreaterThanOrEqual(4.5);
    expect(readableOn("#f59e0b")).toBe("#18181a");
    expect(readableOn("#1e293b")).toBe("#ffffff");
  });
});
