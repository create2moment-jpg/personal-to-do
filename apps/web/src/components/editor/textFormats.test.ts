// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { afterAll, describe, expect, it } from "vitest";
import { noteExtensions } from "../../lib/noteMarkdown";
import { align, clearFormats, TextFormatKeys } from "./textFormats";

const ed = new Editor({ extensions: [...noteExtensions(), TextFormatKeys], content: "" });
afterAll(() => ed.destroy());
const md = () => (ed.storage as unknown as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const load = (src: string) => ed.commands.setContent(src, false);
const place = (text: string) => {
  let at = -1;
  ed.state.doc.descendants((n, pos) => void (n.isText && at < 0 && n.text!.includes(text) && (at = pos + n.text!.indexOf(text))));
  return at;
};
const go = (make: typeof clearFormats) => {
  const tr = make(ed.state);
  if (tr) ed.view.dispatch(tr);
  return !!tr;
};
const line = (a: string, t: string) => `<span style="display: block; text-align: ${a}">${t}</span>`;

describe("the format commands of a note", () => {
  it("aligns every paragraph and heading of the selection, and leaves callout names alone", () => {
    load("# One\n\ntwo\n\n- three\n\n> [!tip] Name\n>\n> four\n\nfive");
    ed.commands.setTextSelection({ from: place("One"), to: place("four") + 2 });
    expect(go((s) => align(s, "center"))).toBe(true);
    expect(md()).toBe(`# ${line("center", "One")}\n\n${line("center", "two")}\n\n- ${line("center", "three")}\n\n> [!tip] Name\n>\n> ${line("center", "four")}\n\nfive`);
    expect(go((s) => align(s, "left"))).toBe(true);
    expect(md()).not.toContain("<span");
  });

  it("aligns the column of a table, never as justified", () => {
    load("| a | b |\n| --- | --- |\n| 1 | 2 |");
    ed.commands.setTextSelection(place("2"));
    expect(go((s) => align(s, "justify"))).toBe(false);
    expect(go((s) => align(s, "right"))).toBe(true);
    expect(md()).toBe("| a | b |\n| --- | ---: |\n| 1 | 2 |");
  });

  it("clears the formats of the paragraph or of the selection only, and keeps links, headings and lists", () => {
    const src = `## ${line("right", '**bold** <u>and</u> [link](https://example.com) ==lit== <span style="color: crimson">red</span>')}\n\n- <u>next</u>`;
    load(src);
    ed.commands.setTextSelection(place("and") + 1);
    expect(go(clearFormats)).toBe(true);
    expect(md()).toBe("## bold and [link](https://example.com) ==lit== red\n\n- <u>next</u>");
    load("a **b** ==c== <u>d e</u>");
    ed.commands.setTextSelection({ from: place("d e"), to: place("d e") + 1 });
    expect(go(clearFormats)).toBe(true);
    expect(md()).toBe("a **b** ==c== d<u> e</u>");
    load("a ==c== d");
    ed.commands.setTextSelection({ from: place("c"), to: place("c") + 1 });
    expect(go(clearFormats)).toBe(true);
    expect(md()).toBe("a c d");
  });

  it("a pasted link is not underlined by its own style", () => {
    const html = '<p><a href="https://example.com" style="text-decoration:underline"><span style="text-decoration:underline;color:#1155cc">x</span></a> <span style="text-decoration:underline">y</span></p>';
    load("");
    ed.view.pasteHTML(html, new Event("paste") as ClipboardEvent);
    expect(md()).toBe("[x](https://example.com) <u>y</u>");
  });
});
