import { describe, expect, it } from "vitest";
import { parseCommand } from "./commands";
import { isNoteLine, lineTarget, lineWords } from "./noteLineText";

describe("a line for a note", () => {
  it("is told apart from a capture", () => {
    for (const t of ["log: x", "LOG : x", ">Calls: x", "  > Calls"]) expect(isNoteLine(t)).toBe(true);
    for (const t of ["logbook: x", "note: x", "a > b", "call: Ana"]) expect(isNoteLine(t)).toBe(false);
  });
  it("keeps its words when the target changes", () => {
    expect(lineTarget(">Calls #Open: ring")).toBe(">calls #open");
    expect(lineTarget("log: a: b")).toBe("log");
    expect(lineWords(">Ca: ring: today")).toBe("ring: today");
    expect(lineWords(">Ca")).toBe("");
  });
  it("is offered by the command menu and previewed in quick capture first", () => {
    expect(parseCommand("log: done the call", [], "2026-12-23")).toMatchObject({ kind: "capture", line: "log: done the call" });
    expect(parseCommand(">Calls: x", [], "2026-12-23")).toMatchObject({ kind: "capture", label: "Add a line to a note: Calls: x" });
  });
});
