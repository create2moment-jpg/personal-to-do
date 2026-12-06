import { describe, expect, it } from "vitest";
import { citedCodes, readableBullet } from "./citations";

const items = { S1: "4 tasks completed, 2h 5m estimated", T1: "Completed: Benchmark BM25 vs. hybrid retrieval" };

describe("citations", () => {
  it("lists distinct codes in order", () => {
    expect(citedCodes("a [S1] b [T1][S1]")).toEqual(["S1", "T1"]);
    expect(citedCodes("no codes [1]")).toEqual([]);
  });
  it("replaces codes with a readable basis", () => {
    expect(readableBullet("Completed 4 tasks [S1] .", items)).toBe("Completed 4 tasks (from: 4 tasks completed, 2h 5m estimated).");
    expect(readableBullet("Shipped the benchmark [T1]", items)).toBe("Shipped the benchmark (from: Completed: Benchmark BM25 vs. hybrid retrieval)");
  });
  it("does not repeat a source that the bullet already says", () => {
    expect(readableBullet("4 tasks completed, 2h 5m estimated [S1]", items)).toBe("4 tasks completed, 2h 5m estimated");
  });
  it("strips unknown codes and truncates long sources", () => {
    expect(readableBullet("Great month [X9]", items)).toBe("Great month");
    expect(readableBullet("x [S1]", { S1: "y".repeat(100) }, 20)).toBe(`x (from: ${"y".repeat(19)}…)`);
  });
});
