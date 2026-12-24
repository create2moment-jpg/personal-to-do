// @vitest-environment jsdom
import { EditorView } from "@tiptap/pm/view";
import { describe, expect, it, vi } from "vitest";
import { guardMarkdown } from "./noteGuard";

describe("the check when a note opens", () => {
  it("reads each block without drawing an editor for it", () => {
    // a note that does not come back as a whole, so that every block is read on its own
    const src = Array.from({ length: 20 }, (_, i) => `## Part ${i}\n\nSome **text** ${i}.\n\n- one\n- two`).join("\n\n") + "\n\n| a |\n|---|\n| b | c |";
    guardMarkdown("warm up"); // the one hidden editor is made (and drawn) once
    const drawn = vi.spyOn(EditorView.prototype, "updateState");
    const out = guardMarkdown(src);
    expect(out).toContain("## Part 19");
    expect(out).not.toBe(src); // the wide table row is still found and kept as written
    expect(drawn.mock.calls.length).toBe(0);
    drawn.mockRestore();
  });
});
