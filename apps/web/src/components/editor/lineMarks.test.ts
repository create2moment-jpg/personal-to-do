// @vitest-environment jsdom
// Marks on a line (B-155): a word in the text, a sign on the screen, set and removed by ordinary transactions.
import { Editor } from "@tiptap/core";
import { afterEach, describe, expect, it } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions } from "../../lib/noteMarkdown";
import { drawn, drawnAfresh, markLines, toggleMark, withoutMarks } from "./lineMarks";
import { lineAt } from "./makeTask";
import { noteTools } from "./noteTools";
import { findPointLine } from "./reveal";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string) => {
  const e = new Editor({ element: document.body.appendChild(document.createElement("div")), extensions: [...noteExtensions(), ...noteTools()], content: guardMarkdown(text) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const at = (e: Editor, text: string, end = false) => {
  let found = 0;
  e.state.doc.descendants((n, pos) => {
    if (!found && n.isTextblock && n.textContent.includes(text)) found = pos + 1 + n.textContent.indexOf(text) + (end ? text.length : 0);
  });
  return found;
};
const toggle = (e: Editor, ...args: Parameters<typeof toggleMark> extends [unknown, ...infer R] ? R : never) => {
  const tr = toggleMark(e.state, ...args);
  if (tr) e.view.dispatch(tr);
};
const press = (e: Editor, k: string, code: number, more: Partial<KeyboardEventInit> = {}) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, keyCode: code, ...more } as KeyboardEventInit)));
const cursor = (e: Editor, pos: number) => e.commands.setTextSelection(pos);

describe("the text", () => {
  it.each(["{important} Ship it", "- {question} who?\n- other", "1. {decision} SQLite", "- [ ] {follow up} ask [[Ana]]", "- [x] {follow up done} asked", "> {question} quoted", "{important} {question} **bold** words", "{decision} a\\\n{question} b", "- [ ] {important}**Now**"])("is read and written back as it is: %s", (text) => {
    const e = open(text);
    expect(md(e)).toBe(text);
    expect(markLines(e.state.doc).some((l) => l.marks.length)).toBe(!text.endsWith("**Now**"));
    expect(md(e)).toBe(text);
  });
  it("braces elsewhere, in code or in a heading are no mark", () => {
    const e = open("say {question} now\n\n`{important}` code\n\n# {decision} title\n\n```\n{question} x\n```");
    expect(markLines(e.state.doc).flatMap((l) => l.marks)).toEqual([]);
    expect(e.view.dom.querySelectorAll(".lm-sign")).toHaveLength(0);
  });
  it("is drawn as a sign with a word for a screen reader", () => {
    const e = open("- {question done} who?");
    const sign = e.view.dom.querySelector(".lm-sign")!;
    expect(sign.querySelector(".sr-only")!.textContent).toBe("Question, done: ");
    expect(sign.querySelector("[aria-hidden]")!.textContent).toBe("✓");
  });
});

describe("marks written without a space", () => {
  it("reads both of two adjacent marks, as the server does", () => {
    const e = open("{question}{follow up} both");
    expect(markLines(e.state.doc).flatMap((l) => l.marks.map((m) => m.kind))).toEqual(["question", "follow up"]);
    expect(withoutMarks("{question}{follow up} both")).toBe("both");
  });
});

describe("a callout's title", () => {
  it("gets no mark, so it stays a callout; the lines under it do", () => {
    const e = open("> [!note] Title here\n> under it");
    at(e, "Title");
    expect(toggle(e, "question")).toBeFalsy();
    e.commands.selectAll();
    toggle(e, "decision");
    expect(md(e)).toContain("[!note] Title here");
    expect(md(e)).not.toContain("{decision} [!note]");
    expect(md(e)).toContain("{decision} under it");
  });
});

describe("a note that cannot be typed in (embedded)", () => {
  it("does not offer a click on its signs", () => {
    const e = open("- {question} one");
    const title = () => e.view.dom.querySelector<HTMLElement>(".lm-sign")!.title;
    expect(title()).toContain("Click");
    const read = new Editor({ element: document.body.appendChild(document.createElement("div")), extensions: [...noteExtensions(), ...noteTools(null)], content: "- {question} one", editable: false });
    editors.push(read);
    expect(read.view.dom.querySelector<HTMLElement>(".lm-sign")!.title).toBe("Question");
  });
});

describe("what is drawn", () => {
  it("is the same after changes as when read afresh", () => {
    const e = open("- {question} one\n- two\n\nthree\n\n{important} four\n\n```\n{decision} code\n```\n\n> {follow up} five");
    const check = () => expect(drawn(e.state)).toEqual(drawnAfresh(e.state));
    const change = (work: () => unknown) => (work(), check());
    check();
    change(() => (at(e, "two"), toggle(e, "decision")));
    change(() => e.commands.insertContent("x"));
    change(() => (at(e, "three"), e.commands.splitBlock()));
    change(() => e.commands.joinBackward());
    change(() => (at(e, "three"), e.commands.toggleBulletList()));
    change(() => (at(e, "four"), e.commands.toggleCodeBlock()));
    change(() => e.commands.undo());
    change(() => (e.commands.selectAll(), e.commands.toggleBold()));
    change(() => e.commands.undo());
    change(() => e.commands.deleteRange({ from: 3, to: 20 }));
    change(() => e.commands.undo());
    change(() => (e.commands.selectAll(), e.commands.deleteSelection()));
    change(() => e.commands.undo());
  });
});

describe("setting and removing", () => {
  it.each([
    ["plain line", "plain line", "{important} plain line"],
    ["- a bullet", "bullet", "- {important} a bullet"],
    ["1. a number", "number", "1. {important} a number"],
    ["- [x] a box", "box", "- [x] {important} a box"],
    ["**bold** first", "first", "{important} **bold** first"],
    ["{question} two", "two", "{question} {important} two"],
  ])("%s, and back again", (before, where, after) => {
    const e = open(before);
    cursor(e, at(e, where, true));
    press(e, "I", 73, { altKey: true, shiftKey: true });
    expect(md(e)).toBe(after);
    press(e, "I", 73, { altKey: true, shiftKey: true });
    expect(md(e)).toBe(before);
  });
  it("several lines at once, one Undo", () => {
    const text = "- one\n- {question} two\n- three\n\nfour";
    const e = open(text);
    toggle(e, "question", at(e, "one"), at(e, "three", true));
    expect(md(e)).toBe("- {question} one\n- {question} two\n- {question} three\n\nfour");
    e.commands.undo();
    expect(md(e)).toBe(text);
    toggle(e, "question", at(e, "two"), at(e, "two", true));
    expect(md(e)).toBe("- one\n- two\n- three\n\nfour");
  });
});

describe("the keys pass over the hidden word", () => {
  it("the cursor does not stop before the words", () => {
    const e = open("{important} now");
    cursor(e, 1);
    expect(e.state.selection.from).toBe(at(e, "now"));
  });
  it("Backspace takes the mark off, not a letter", () => {
    const e = open("first\n\n{important} now");
    cursor(e, at(e, "now"));
    press(e, "Backspace", 8);
    expect(md(e)).toBe("first\n\nnow");
  });
  it("Enter before the words leaves the mark with them", () => {
    const e = open("- {important} now");
    cursor(e, at(e, "now"));
    press(e, "Enter", 13);
    const lines = markLines(e.state.doc);
    expect(lines.map((l) => [l.marks.length, e.state.doc.textBetween(l.start, l.end)])).toEqual([[0, ""], [1, "{important} now"]]);
  });
  it("ArrowLeft goes to the line above", () => {
    const e = open("first\n\n{important} now");
    cursor(e, at(e, "now"));
    press(e, "ArrowLeft", 37);
    expect(e.state.selection.from).toBe(at(e, "first", true));
  });
});

describe("other parts", () => {
  it("a task made from the line does not get the mark", () => {
    const e = open("- [ ] {follow up} call Ana");
    expect(lineAt(e.state, at(e, "call"))!.text).toBe("call Ana");
    expect(withoutMarks("{question done} x {important}")).toBe("x {important}");
  });
  it("the list goes to the marked line", () => {
    const e = open("{important} a\n\nplain\n\n- {question} b\n- {question} b");
    const lines = markLines(e.state.doc).filter((l) => l.marks.length);
    expect(findPointLine(e, -3, "b")).toBe(lines[2]!.block);
    expect(findPointLine(e, -1, "a")).toBe(lines[0]!.block);
  });
});
