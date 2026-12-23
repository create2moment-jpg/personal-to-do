import { describe, expect, it } from "vitest";
import { groupPoints, isOld, matching } from "./openPoints";
import type { NotePoints, OpenPoints } from "./types";

const note = (id: string, project: string | null, ...points: [string, string[]][]): NotePoints => ({
  note_id: id,
  title: `Note ${id}`,
  rev: 1,
  updated_at: "2026-12-01T00:00:00+00:00",
  project_id: project,
  points: points.map(([text, people], position) => ({ position, digest: "d", heading: "", text, task: null, people })),
});
const data: OpenPoints = {
  notes: [note("a", null, ["ask about budget", ["p1", "p2"]], ["nobody's", []]), note("b", "x", ["send figures", ["p2"]])],
  people: { p1: "Ana", p2: "Bo" },
  projects: { x: "Atlas" },
};
const shape = (by: "note" | "person" | "project") => groupPoints(data, data.notes, by).map((g) => [g.name, g.lines.map((l) => l.point.text)]);

describe("open points", () => {
  it("groups by note, person and project, with the rest last", () => {
    expect(shape("note")).toEqual([["Note a", ["ask about budget", "nobody's"]], ["Note b", ["send figures"]]]);
    expect(shape("person")).toEqual([["Ana", ["ask about budget"]], ["Bo", ["ask about budget", "send figures"]], ["No person", ["nobody's"]]]);
    expect(shape("project")).toEqual([["Atlas", ["send figures"]], ["No project", ["ask about budget", "nobody's"]]]);
    const keys = groupPoints(data, data.notes, "person").flatMap((g) => g.lines.map((l) => l.key));
    expect(new Set(keys).size).toBe(keys.length);
  });
  it("filters by the words of the line, the note, a person or the project", () => {
    const found = (text: string) => matching(data, text).flatMap((n) => n.points.map((p) => p.text));
    expect(found("atlas")).toEqual(["send figures"]);
    expect(found("bo bud")).toEqual(["ask about budget"]);
    expect(found("note nobody")).toEqual(["nobody's"]);
  });
  it("is old after 90 days", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(isOld("2026-09-03T00:00:00Z", now)).toBe(false);
    expect(isOld("2026-09-01T00:00:00Z", now)).toBe(true);
  });
});
