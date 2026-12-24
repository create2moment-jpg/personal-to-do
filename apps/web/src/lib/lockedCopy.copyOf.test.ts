import { describe, expect, it, vi } from "vitest";
import { api } from "./api";
import { createNoteCopy } from "./lockedCopy";

describe("a copy of a note's text", () => {
  it("says which note it comes from, so that what holds for that one holds for the copy", async () => {
    vi.spyOn(api, "note").mockResolvedValue({ id: "source", locked: false } as never);
    const made = vi.spyOn(api, "createNote").mockResolvedValue({ id: "copy" } as never);
    await createNoteCopy("source", { title: "T", body: "text" });
    expect(made).toHaveBeenCalledWith(expect.objectContaining({ copy_of: "source" }));
  });
});
