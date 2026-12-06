import { describe, expect, it } from "vitest";
import { errorText, friendlyMessage } from "./errors";

describe("friendly errors", () => {
  it("turns server messages into sentences with a next step", () => {
    expect(friendlyMessage("blocked by unfinished dependency: 'Write spec'")).toMatch(/waiting on “Write spec”.*Finish that one first/);
    expect(friendlyMessage("dependency would create a cycle")).toMatch(/wait on each other/);
    expect(friendlyMessage("project 'Home' already exists")).toBe("You already have a project called “Home”. Choose another name.");
    expect(errorText(new TypeError("Failed to fetch"))).toMatch(/Can't reach Personal OS/);
  });
  it("leaves other messages alone", () => {
    expect(friendlyMessage("title is required")).toBe("title is required");
  });
});
