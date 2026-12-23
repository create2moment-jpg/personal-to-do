// @vitest-environment jsdom
// A second save changes nothing, for every sample of every review but the slowest (noteCorpusLarge.test.ts).
import { describe, expect, it } from "vitest";
import { CORPUS } from "./noteCorpus";
import { ALL, others, slowest, stable } from "./noteCorpusKit";

describe("every corpus is stable: saving what was saved changes nothing", () => {
  it("has the samples of all reviews", () => {
    expect(ALL.length).toBeGreaterThanOrEqual(48 + Object.keys(CORPUS).length);
    expect(slowest.length).toBe(1);
    expect(others.length + slowest.length).toBe(ALL.length);
  });

  stable(others);
});
