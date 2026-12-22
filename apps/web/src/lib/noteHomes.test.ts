import { describe, expect, it } from "vitest";
import { areaRows, describeHome, destinations, filterParams, hidesArchived, type Homes, newNotePlace, type NoteArea, nudge, placeFilter, placeScore, placeTitle, rankPlaces, withQuick } from "./noteHomes";

const area = (id: string, name: string, parent_id: string | null = null, position = 1, count = 0): NoteArea => ({ id, name, parent_id, position, count, created_at: "", updated_at: "" });
const homes: Homes = {
  homes: [
    { home: "inbox", name: "Inbox", standard_name: "Inbox", count: 3 },
    { home: "area", name: "Life topics", standard_name: "Areas", count: 3 },
  ],
  projects: [
    { id: "p1", name: "Website", status: "active", count: 2, description: "", area: null, color: null, emoji: null, created_at: "", updated_at: "" },
    { id: "p2", name: "Old", status: "archived", count: 1, description: "", area: null, color: null, emoji: null, created_at: "", updated_at: "" },
  ],
  areas: [area("a", "Career", null, 1, 1), area("b", "Team", null, 2), area("c", "Feedback", "a", 1, 2)],
  views: [{ id: "v", name: "Work", filter: { tags: ["work"], text: "plan" }, position: 1 }],
};

describe("areas", () => {
  it("are rows in tree order, with the notes of sub-folders counted in", () => {
    expect(areaRows(homes.areas).map((r) => [r.path.join("/"), r.depth, r.total, r.hasChildren])).toEqual([
      ["Career", 0, 3, true],
      ["Career/Feedback", 1, 2, false],
      ["Team", 0, 0, false],
    ]);
  });
  it("an area whose parent is missing is still shown", () => {
    expect(areaRows([area("x", "Lost", "gone")]).map((r) => r.name)).toEqual(["Lost"]);
  });
  it("move one step among their siblings", () => {
    const same = [area("a", "A", null, 1), area("b", "B", null, 1), area("c", "C", null, 1)];
    expect(nudge(same, "c", -1)).toEqual([{ id: "c", position: 2 }, { id: "b", position: 3 }]);
    expect(nudge(same, "a", -1)).toBeNull();
    expect(nudge(homes.areas, "c", 1)).toBeNull(); // no sibling: it stays inside its parent
  });
});

describe("places", () => {
  it("become filters, and a place that is gone is noticed", () => {
    expect(placeFilter("all", homes)).toEqual({});
    expect(placeFilter("project:p1", homes)).toEqual({ home: "project", project_id: "p1" });
    expect(placeFilter("area:nope", homes)).toBeNull();
    expect(placeFilter("area:nope", undefined)).not.toBeNull(); // still loading is not gone
    expect(placeFilter("own:v", homes)).toEqual({ tags: ["work"], text: "plan" });
    expect(placeFilter("own:gone", homes)).toBeNull();
    expect(placeFilter("person:x", homes, [])).toBeNull();
    expect(placeFilter("rubbish", homes)).toBeNull();
  });
  it("have titles, with the owner's own names", () => {
    expect(placeTitle("home:area", homes)).toBe("Life topics");
    expect(placeTitle("home:library", homes)).toBe("Library");
    expect(placeTitle("view:week", homes)).toBe("This week");
  });
  it("say where a new note goes", () => {
    expect(newNotePlace({ home: "area", area_id: "a" })).toEqual({ home: "area", area_id: "a" });
    expect(newNotePlace({ home: "project" })).toEqual({ home: "inbox" }); // which project? unknown
    expect(newNotePlace({ home: "archive" })).toEqual({ home: "inbox" });
    expect(newNotePlace({ tags: ["x"] })).toEqual({ home: "inbox" });
  });
});

describe("filters", () => {
  it("quick filters add to a view", () => {
    expect(withQuick(homes.views[0]!.filter, { tag: "urgent", text: " q3 ", kind: "idea" })).toEqual({ tags: ["work", "urgent"], text: "plan q3", kind: "idea" });
    expect(withQuick({}, {})).toEqual({});
  });
  it("the archive stays out of lists but not out of searches", () => {
    expect(hidesArchived({})).toBe(true);
    expect(hidesArchived({ home: "archive" })).toBe(false);
    expect(hidesArchived({ text: "x" })).toBe(false);
  });
  it("are sent with one tag parameter per tag", () => {
    expect(filterParams({ home: "inbox", tags: ["a", "b/c"] }, { limit: 5, sort: undefined })).toBe("home=inbox&limit=5&tag=a&tag=b%2Fc");
  });
});

describe("Move to…", () => {
  it("offers every live home once; archived projects are not a destination", () => {
    expect(destinations(homes).map((d) => d.path)).toEqual(["Inbox", "Library", "Archive", "Projects › Website", "Life topics › Career", "Life topics › Career › Feedback", "Life topics › Team"]);
  });
  it("finds a place only by words that are really in it, the best fit first", () => {
    expect(placeScore("Deep Learning Reading Group", "Projects › Deep Learning Reading Group", "fee")).toBe(0);
    expect(placeScore("Feedback", "Areas › Career › Feedback", "fee")).toBeGreaterThan(placeScore("Coffee", "Areas › Coffee", "fee"));
    expect(placeScore("Feedback", "Areas › Career › Feedback", "career feed")).toBeGreaterThan(0);
    expect(rankPlaces(destinations(homes), "e").map((d) => d.label).slice(0, 2)).toEqual(["Archive", "Website"]);
    expect(rankPlaces(destinations(homes), "career").map((d) => d.label)).toEqual(["Career", "Feedback"]);
    expect(placeScore("Entwürfe", "Areas › Entwürfe", "entwurfe")).toBe(1);
  });
  it("a note's home in words", () => {
    expect(describeHome({ home: "area", area_id: "c" }, homes).path).toBe("Life topics › Career › Feedback");
    expect(describeHome({ home: "project", project_id: "p2" }, homes).short).toBe("Old");
    expect(describeHome({}, homes).id).toBe("home:inbox");
  });
});
