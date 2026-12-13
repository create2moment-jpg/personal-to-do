import { describe, expect, it } from "vitest";
import { MAX_ESTIMATE, sanitizeStep, stepEstimate } from "./estimate";

describe("stepEstimate", () => {
  it("steps up and down by the step", () => {
    expect(stepEstimate(30, 1, 15)).toBe(45);
    expect(stepEstimate(45, 1, 15)).toBe(60);
    expect(stepEstimate(60, -1, 15)).toBe(45);
  });
  it("goes from no estimate to one step, and back to none at zero", () => {
    expect(stepEstimate(null, 1, 15)).toBe(15);
    expect(stepEstimate(null, -1, 15)).toBeNull();
    expect(stepEstimate(15, -1, 15)).toBeNull();
    expect(stepEstimate(5, -1, 15)).toBeNull();
  });
  it("snaps an odd value to the grid in the direction of the click", () => {
    expect(stepEstimate(37, 1, 15)).toBe(45);
    expect(stepEstimate(37, -1, 15)).toBe(30);
    expect(stepEstimate(45, 1, 10)).toBe(50);
  });
  it("never goes over 8 hours", () => {
    expect(stepEstimate(MAX_ESTIMATE, 1, 15)).toBe(MAX_ESTIMATE);
    expect(stepEstimate(470, 1, 30)).toBe(480);
    expect(stepEstimate(450, 1, 30)).toBe(480);
    expect(stepEstimate(475, 1, 10)).toBe(480 - (480 % 10));
  });
  it("accepts only the offered steps", () => {
    expect(sanitizeStep(10)).toBe(10);
    expect(sanitizeStep(7)).toBe(15);
    expect(sanitizeStep("x")).toBe(15);
  });
});

describe("a value above the most", () => {
  it("is left alone by +, and - steps down from it", () => {
    expect(stepEstimate(600, 1, 15)).toBe(600);
    expect(stepEstimate(600, -1, 15)).toBe(MAX_ESTIMATE);
  });
});
