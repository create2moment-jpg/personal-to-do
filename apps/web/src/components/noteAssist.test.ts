// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { noteExtensions } from "../lib/noteMarkdown";
import { droppedUrls, insertInline, markdownOfRange } from "./NoteAssist";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (src: string) => {
  const e = new Editor({ extensions: noteExtensions(), content: src });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as unknown as { markdown: { getMarkdown: () => string; parser: { parse: (s: string, o?: { inline?: boolean }) => string } } }).markdown.getMarkdown();

describe("Improve on a selection keeps formatting", () => {
  const src = "First paragraph.\n\nSecond has [docs link](https://example.org/docs) and **bold** and `code` and ![pic](/api/notes/files/a.png) here.\n\nThird.";

  it("sends the selection as Markdown, not as bare text", () => {
    const e = open(src);
    let from = 0;
    let to = 0;
    e.state.doc.descendants((n, pos) => {
      if (n.isTextblock && n.textContent.startsWith("Second")) (from = pos + 1), (to = pos + n.nodeSize - 1);
    });
    expect(markdownOfRange(e, from, to)).toBe("Second has [docs link](https://example.org/docs) and **bold** and `code` and ![pic](/api/notes/files/a.png) here.");
  });

  it("puts the rewritten Markdown back as formatting, inside the paragraph", () => {
    const e = open(src);
    let from = 0;
    let to = 0;
    e.state.doc.descendants((n, pos) => {
      if (n.isTextblock && n.textContent.startsWith("Second")) (from = pos + 1), (to = pos + n.nodeSize - 1);
    });
    insertInline(e, from, to, "Second: a [docs link](https://example.org/docs), **bold**, `code`.");
    expect(md(e).trimEnd()).toBe("First paragraph.\n\nSecond: a [docs link](https://example.org/docs), **bold**, `code`.\n\nThird.");
  });

  it("flags a link the model dropped", () => {
    expect(droppedUrls("see [docs](https://example.org/docs) and https://x.org/a", "see the docs and https://x.org/a")).toEqual(["https://example.org/docs"]);
    expect(droppedUrls("see [docs](https://example.org/docs)", "read the [docs](https://example.org/docs) now")).toEqual([]);
    expect(droppedUrls("![pic](/api/notes/files/a.png)", "a picture")).toEqual(["/api/notes/files/a.png"]);
  });
});
