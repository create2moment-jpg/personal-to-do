import { describe, expect, it } from "vitest";
import { parseTimeInput } from "./timeInput";

describe("parseTimeInput", () => {
  it("reads the ways people type a start time", () => {
    expect(parseTimeInput("14:30")).toBe("14:30");
    expect(parseTimeInput("9")).toBe("09:00");
    expect(parseTimeInput("930")).toBe("09:30");
    expect(parseTimeInput("0930")).toBe("09:30");
    expect(parseTimeInput("9.30")).toBe("09:30");
    expect(parseTimeInput("9am")).toBe("09:00");
    expect(parseTimeInput("9:30 PM")).toBe("21:30");
    expect(parseTimeInput("12am")).toBe("00:00");
    expect(parseTimeInput("12pm")).toBe("12:00");
    expect(parseTimeInput("noon")).toBe("12:00");
    expect(parseTimeInput("0:00")).toBe("00:00");
    expect(parseTimeInput("00:30")).toBe("00:30");
  });
  it("rejects what is not a time", () => {
    for (const bad of ["", "25", "13pm", "0pm", "9:75", "abc", "24:00", "1234567", "0", "00"]) expect(parseTimeInput(bad)).toBeNull();
  });
});
