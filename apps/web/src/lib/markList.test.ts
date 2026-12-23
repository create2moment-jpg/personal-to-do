import { describe, expect, it } from "vitest";
import { filterMarks, NO_FILTER } from "./markList";
import type { Marks } from "./types";

const line = (position: number, people: string[], ...marks: [string, boolean][]) => ({ position, digest: "d", heading: "", text: `l${position}`, people, marks: marks.map(([kind, done]) => ({ kind, done })) });
const note = (note_id: string, date: string, meeting_id: string | null, ...lines: ReturnType<typeof line>[]) => ({ note_id, title: note_id, rev: 1, date, meeting_id, meeting: meeting_id, lines });
const data: Marks = {
  people: { p: "Priya" },
  notes: [note("a", "2026-12-20", "m1", line(0, ["p"], ["question", true]), line(1, [], ["important", false])), note("b", "2026-11-01", null, line(0, [], ["follow up", false], ["question", true]))],
};
const found = (f: Partial<typeof NO_FILTER>) => filterMarks(data, { ...NO_FILTER, ...f }).flatMap((n) => n.lines.map((l) => `${n.note_id}${l.position}`));

describe("the filter of the marks", () => {
  it("leaves done lines out unless asked for", () => {
    expect(found({})).toEqual(["a1", "b0"]);
    expect(found({ done: true })).toEqual(["a0", "a1", "b0"]);
    expect(found({ kind: "question" })).toEqual([]);
    expect(found({ kind: "question", done: true })).toEqual(["a0", "b0"]);
  });
  it("by person, meeting and date", () => {
    expect(found({ person: "p", done: true })).toEqual(["a0"]);
    expect(found({ meeting: "*" })).toEqual(["a1"]);
    expect(found({ meeting: "m1" })).toEqual(["a1"]);
    expect(found({ to: "2026-11-30" })).toEqual(["b0"]);
    expect(found({ from: "2026-12-01" })).toEqual(["a1"]);
  });
});
