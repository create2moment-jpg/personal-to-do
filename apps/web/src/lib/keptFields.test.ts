import { afterEach, describe, expect, it } from "vitest";
import { projectName } from "./keptFields";
import { queryClient } from "./queries";

describe("the project a message names", () => {
  afterEach(() => queryClient.clear());

  // an opened week is kept under the page's key too, and has no project: here it is the first one found
  it("is read from the page, past an opened week kept under the same key", () => {
    queryClient.setQueryData(["project-page", "p1", "week", "2026-12-21"], { weeks: [], boards_from: null });
    expect(projectName("p1")).toBeUndefined();
    queryClient.setQueryData(["project-page", "p1", false], { project: { id: "p1", name: "Atlas" } });
    expect(projectName("p1")).toBe("Atlas");
  });
});
