// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { describe, expect, it } from "vitest";
import { fileLabel, fileMarkdown, filesIn } from "./noteFiles";
import { noteExtensions } from "./noteMarkdown";

const href = `/api/notes/files/${"a".repeat(64)}.pdf`;
const open = (content: string) => new Editor({ extensions: noteExtensions(), content });
const md = (e: Editor) => (e.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const links = (e: Editor) => {
  const out: [string, string][] = [];
  e.state.doc.descendants((n) => {
    const m = n.marks.find((x) => x.type.name === "link");
    if (m) out.push([n.text!, m.attrs.href as string]);
  });
  return out;
};

const NAMES = ["a > b <c.pdf", "<b>bold</b>.pdf", "&amp; &copy; &#65;.pdf", "[[x]].pdf", "a].pdf", "[a.pdf", "x](y).pdf", "`code` *s* _u_ ~~t~~ $m$ $$n$$.pdf", "back\\slash.pdf", "!x ==h== #tag.pdf", "[^1] [!note].pdf", "www.example.com a@b.de.pdf", "https://x.y/z.pdf", "| pipe | .pdf", "^id %%c%% .pdf"];

describe("a file's name in the note", () => {
  it.each(NAMES)("comes back as a chip when written while the note was left: %s", (name) => {
    const src = `before\n\n${fileMarkdown(name, href, 5)}`;
    const e = open(src);
    expect(links(e).map((l) => l[0]).join("")).toBe(fileLabel(name));
    expect(new Set(links(e).map((l) => l[1]))).toEqual(new Set([href]));
    expect(e.state.doc.textContent).toBe(`before${fileLabel(name)}`);
    const again = open(md(e));
    expect(again.state.doc.textContent).toBe(`before${fileLabel(name)}`);
    expect(links(again)).toEqual(links(e));
    expect(filesIn(md(e)).map((f) => f.href)).toEqual([href]);
  });

  it.each(NAMES)("comes back as a chip when put in by the editor: %s", (name) => {
    const e = open("before");
    e.commands.insertContentAt(e.state.doc.content.size - 1, { type: "text", text: fileLabel(name), marks: [{ type: "link", attrs: { href, title: "5 B" } }] });
    const again = open(md(e));
    expect(again.state.doc.textContent).toBe(`before${fileLabel(name)}`);
    expect(links(again).map((l) => l[0]).join("")).toBe(fileLabel(name));
  });

  it("has no direction or control signs", () => {
    expect(fileLabel("invoice\u202Efdp.exe\u0007\u200F")).toBe("invoicefdp.exe");
  });
});
