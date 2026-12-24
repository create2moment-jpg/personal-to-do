// @vitest-environment jsdom
// The toolbar on selected text, the keys, "Undo" of a deleted block, and saving: the actions go the same way as typing.
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { noteExtensions } from "../../lib/noteMarkdown";
import { followServer, NoteSaver } from "../../lib/noteSaver";
import { chunks, duplicate, move, remove, sameUnit, turnInto, serializerOf, unitAt } from "./blockModel";
import { isHighlighted, toggleHighlight } from "./highlight";
import { noteTools } from "./noteTools";
import { linkAddress, readable, taskFrom } from "./selectionText";
import { putBack, takeBack } from "./undoDelete";

const editors: Editor[] = [];
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string, onUpdate?: (e: Editor) => void) => {
  const e = new Editor({ extensions: [...noteExtensions(), ...noteTools()], content: guardMarkdown(text), onUpdate: ({ editor }) => onUpdate?.(editor as Editor) });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const select = (e: Editor, text: string) => {
  e.state.doc.descendants((n, pos) => {
    if (n.isTextblock && n.textContent.includes(text)) {
      const from = pos + 1 + n.textContent.indexOf(text);
      e.commands.setTextSelection({ from, to: from + text.length });
    }
  });
};
const key = (e: Editor, k: string, mods: object, code: number) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, keyCode: code, ...mods } as KeyboardEventInit)));

describe("highlight", () => {
  const hl = (src: string, text: string) => {
    const e = open(src);
    select(e, text);
    const tr = toggleHighlight(e.state);
    if (tr) e.view.dispatch(tr);
    return e;
  };
  it("writes ==text==, reads it back, and takes it off again", () => {
    const e = hl("some plain words here", "plain words");
    expect(md(e)).toBe("some ==plain words== here");
    expect(isHighlighted(e.state)).toBe(true);
    expect(e.view.dom.querySelector("mark.hl")!.textContent).toBe("plain words");
    expect(md(open(md(e)))).toBe(md(e));
    e.view.dispatch(toggleHighlight(e.state)!);
    expect(md(e)).toBe("some plain words here");
  });
  it("keeps the other formatting, and never cuts into code, maths or links", () => {
    expect(md(hl("a **bold** b", "bold"))).toBe("a ==**bold**== b");
    expect(md(hl("a **bold text** b", "text"))).toBe("a **bold ==text==** b");
    expect(md(hl("x **bo**ld y", "bold"))).toBe("x ==**bo**ld== y");
    expect(md(hl("see [[Some note|it]] now", "note|it"))).toBe("see ==[[Some note|it]]== now");
    expect(md(hl("run `npm test` now", "test"))).toBe("run ==`npm test`== now");
    expect(md(hl("is $a_1 + b$ so", "b"))).toBe("is ==$a_1 + b$== so");
    expect(md(hl("a [link](https://e.org) b", "a link b"))).toBe("==a [link](https://e.org) b==");
  });
  it("covers several blocks, one highlight each, blanks left out", () => {
    const e = open("one two\n\n- three\n- four");
    e.commands.selectAll();
    e.view.dispatch(toggleHighlight(e.state)!);
    expect(md(e)).toBe("==one two==\n\n- ==three==\n- ==four==");
    const f = hl("a word ", "word");
    expect(md(f)).toBe("a ==word==");
  });
  it("joins with highlights it touches, and leaves `==` that is no highlight alone", () => {
    expect(md(hl("a ==b== c", "b== c"))).toBe("a ==b c==");
    const e = open("if a == b and c == d");
    expect(e.view.dom.querySelector("mark.hl")).toBeNull();
    expect(md(e)).toBe("if a == b and c == d");
    expect(toggleHighlight(open("```\ncode\n```").state)).toBeNull();
  });
});

describe("links and tasks from selected text", () => {
  it("completes an address, and refuses what is none", () => {
    expect(linkAddress("https://e.org/a?b=1")).toBe("https://e.org/a?b=1");
    expect(linkAddress(" example.org/x ")).toBe("https://example.org/x");
    expect(linkAddress("me@example.org")).toBe("mailto:me@example.org");
    for (const bad of ["", "two words", "javascript:alert(1)", "data:text/html,x", "plain", "file:///etc/passwd"]) expect(linkAddress(bad)).toBeNull();
  });
  it("names a task after the first line and keeps the rest", () => {
    const e = open("Ask [[Bob Smith|Bob]] about ==the budget==\n\n- first\n- second");
    e.commands.selectAll();
    expect(taskFrom(e.state, "Plan")).toEqual({ title: "Ask Bob about the budget", description: "Ask Bob about the budget\nfirst\nsecond\n\nFrom the note [[Plan]]" });
    const long = open("x".repeat(300));
    long.commands.selectAll();
    const t = taskFrom(long.state, "P")!;
    expect(t.title.length).toBe(200);
    expect(t.description).toContain("x".repeat(300));
    expect(readable("![[A]] and [[B#C]]")).toBe("A and B#C");
  });
});

describe("keys", () => {
  it("Alt+Shift+Up / Down moves the block with the cursor in it, and does nothing at the ends", () => {
    const e = open("one\n\ntwo\n\nthree");
    select(e, "two");
    expect(key(e, "ArrowUp", { altKey: true, shiftKey: true }, 38)).toBe(true);
    expect(md(e)).toBe("two\n\none\n\nthree");
    expect(e.state.doc.textBetween(e.state.selection.from, e.state.selection.to)).toBe("two");
    expect(key(e, "ArrowUp", { altKey: true, shiftKey: true }, 38)).toBe(true);
    expect(md(e)).toBe("two\n\none\n\nthree");
    key(e, "ArrowDown", { altKey: true, shiftKey: true }, 40);
    key(e, "ArrowDown", { altKey: true, shiftKey: true }, 40);
    expect(md(e)).toBe("one\n\nthree\n\ntwo");
    e.commands.undo(); // each move is a step of its own
    expect(md(e)).toBe("one\n\ntwo\n\nthree");
  });
  it("moves all blocks the selection reaches", () => {
    const e = open("one\n\ntwo\n\nthree\n\nfour");
    e.commands.setTextSelection({ from: 7, to: 12 });
    key(e, "ArrowDown", { altKey: true, shiftKey: true }, 40);
    expect(md(e)).toBe("one\n\nfour\n\ntwo\n\nthree");
  });
});

describe("a deleted block comes back", () => {
  it("to its place, also after more typing", () => {
    const e = open("one\n\ntwo\n\nthree");
    const u = { kind: "block" as const, ...chunks(e.state.doc)[1]! };
    const content = e.state.doc.slice(u.from, u.to).content;
    e.view.dispatch(remove(e.state, u)!);
    e.commands.insertContentAt(1, { type: "text", text: "Z" });
    e.view.dispatch(putBack(e.state.tr, content, u.from + 1, null));
    expect(md(e)).toBe("Zone\n\ntwo\n\nthree");
  });
  it("as a list item in its list, or as a list of its own when that is gone", () => {
    const e = open("- a\n- b\n\nx");
    const u = unitAt(e.state.doc, 7)!;
    const list = e.state.doc.child(0);
    const content = e.state.doc.slice(u.from, u.to).content;
    e.view.dispatch(remove(e.state, u)!);
    expect(md({ ...e, storage: e.storage } as Editor)).toBe("- a\n\nx");
    e.view.dispatch(putBack(e.state.tr, content, u.from, list));
    expect(md(e)).toBe("- a\n- b\n\nx");
    e.commands.setContent("text");
    e.view.dispatch(putBack(e.state.tr, content, 99, list));
    expect(md(e)).toBe("text\n\n- b");
  });
});

describe("saving", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());
  const setup = (text: string, answers: unknown[] = []) => {
    const sent: { body?: string; base: number | null }[] = [];
    let rev = 1;
    const saver = new NoteSaver<{ rev: number }>(`n${Math.random()}`, {
      send: async (changes, o) => {
        sent.push({ body: changes.body, base: o.baseRev ?? null });
        const a = answers.shift();
        if (a) throw a;
        return { rev: ++rev };
      },
      onSaved: () => undefined,
    });
    saver.setRev({ rev: 1 });
    const e = open(text, (ed) => saver.queue({ body: md(ed) }));
    return { e, saver, sent };
  };

  it("opening saves nothing; each action is saved like typing", async () => {
    const { e, saver, sent } = setup("one\n\ntwo\n\nthree");
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent).toEqual([]);
    e.view.dispatch(move(e.state, { kind: "block", ...chunks(e.state.doc)[2]! }, -1)!);
    expect(saver.state).toBe("dirty");
    await saver.flush();
    e.view.dispatch(duplicate(e.state, { kind: "block", ...chunks(e.state.doc)[0]! })!);
    await saver.flush();
    e.view.dispatch(turnInto(e.state, { kind: "block", ...chunks(e.state.doc)[0]! }, "h1", serializerOf(e))!);
    await saver.flush();
    e.commands.undo();
    await saver.flush();
    expect(sent.map((s) => s.body)).toEqual(["one\n\nthree\n\ntwo", "one\n\none\n\nthree\n\ntwo", "# one\n\none\n\nthree\n\ntwo", "one\n\none\n\nthree\n\ntwo"]);
    expect(sent.map((s) => s.base)).toEqual([1, 2, 3, 4]);
  });

  it("a move on top of a newer stored note is a conflict: nothing is overwritten, nothing is dropped", async () => {
    const { e, saver, sent } = setup("one\n\ntwo", [Object.assign(new Error("changed"), { status: 409 })]);
    e.view.dispatch(move(e.state, { kind: "block", ...chunks(e.state.doc)[1]! }, -1)!);
    await saver.flush();
    expect(saver.state).toBe("conflict");
    expect(saver.unsaved.body).toBe("two\n\none");
    expect(followServer(9, saver, false)).toBe(false); // the stored text is not put over it either
    e.view.dispatch(duplicate(e.state, { kind: "block", ...chunks(e.state.doc)[0]! })!);
    await vi.advanceTimersByTimeAsync(5000);
    expect(sent.length).toBe(1); // and nothing more is sent until the person has chosen
    expect(saver.unsaved.body).toBe("two\n\ntwo\n\none");
  });

  it("a block held by a menu or a drag is let go when the note changed under it", () => {
    const e = open("one\n\ntwo\n\nthree");
    const before = e.state.doc;
    const u = { kind: "block" as const, ...chunks(before)[1]! };
    e.commands.insertContentAt(before.content.size, { type: "paragraph", content: [{ type: "text", text: "more" }] });
    expect(sameUnit(before, e.state.doc, u)).toBe(true); // changed elsewhere in the note
    e.commands.setContent("one\n\nTWO\n\nthree", false);
    expect(sameUnit(before, e.state.doc, u)).toBe(false);
    e.commands.setContent("x", false);
    expect(sameUnit(before, e.state.doc, u)).toBe(false);
  });
});

describe("Undo in the message about dropped ticks", () => {
  const setup = () => {
    const e = open("top\n\n- [x] a\n- [ ] b\n\nend");
    const before = e.state.doc;
    e.view.dispatch(turnInto(e.state, { kind: "block", ...chunks(before)[1]! }, "bullets", serializerOf(e))!);
    return { e, before, after: e.state.doc };
  };
  it("brings the ticks back also after typing elsewhere, and never over text changed since", () => {
    const { e, before, after } = setup();
    const tr1 = e.state.tr.insertText("Z", 1);
    e.view.dispatch(tr1);
    e.view.dispatch(takeBack(e.state.tr, before, after, tr1.mapping)!);
    expect(md(e)).toBe("Ztop\n\n- [x] a\n- [ ] b\n\nend");
    const f = setup();
    const tr2 = f.e.state.tr.insertText("new", f.e.state.doc.content.size - 10);
    f.e.view.dispatch(tr2);
    expect(takeBack(f.e.state.tr, f.before, f.after, tr2.mapping)).toBeNull();
  });
});

describe("a callout's label", () => {
  const box = (e: Editor) => e.view.dom.querySelector("blockquote")!;
  const label = (e: Editor) => box(e).querySelector(".callout-label");
  const hidden = (e: Editor) => box(e).querySelector(".callout-marker")!.classList.contains("hl-hidden");
  const focus = (e: Editor, on: boolean) => e.view.dispatch(e.state.tr.setMeta(on ? "focus" : "blur", {}));
  it("shows a name and an icon, and the raw text only while the cursor is in its line", () => {
    const e = open("> [!tip] Mind\n> body\n\nafter");
    const before = md(e);
    expect(label(e)!.textContent).toBe("Tip");
    expect(label(e)!.querySelector("svg")).not.toBeNull();
    expect(hidden(e)).toBe(true);
    focus(e, true);
    e.commands.setTextSelection(4);
    expect(hidden(e)).toBe(false);
    expect(label(e)).toBeNull();
    e.commands.setTextSelection(2 + "[!tip] Mind".length + 2);
    expect(hidden(e)).toBe(true); // the second line of the same paragraph
    e.commands.setTextSelection(4);
    focus(e, false);
    expect(hidden(e)).toBe(true);
    expect(md(e)).toBe(before);
  });
  it("does not say the name twice, names kinds it does not know, and follows what is typed", () => {
    expect(label(open("> [!warning] Warning\n> x"))!.textContent).toBe("");
    expect(label(open("> [!recipe]- Soup\n> x"))!.textContent).toBe("Recipe");
    const e = open("x\n\n> [!tip] Mind\n>\n> body");
    e.view.dispatch(e.state.tr.insertText("abc", 2));
    select(e, "body");
    e.view.dispatch(e.state.tr.insertText("more", e.state.selection.from));
    expect(label(e)!.textContent).toBe("Tip");
    e.view.dispatch(e.state.tr.delete(e.state.doc.child(0).nodeSize + 2, e.state.doc.child(0).nodeSize + 8));
    expect(label(e)).toBeNull();
  });
});

describe("highlights while typing", () => {
  it("are always what a fresh look at the text would show", () => {
    const e = open("one ==two== three\n\nfour ==five six== end\n\n`==no==`");
    const marks = (x: Editor) => [...x.view.dom.querySelectorAll("mark.hl")].map((m) => m.textContent).join("|");
    let seed = 7;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 300; i++) {
      const at = 1 + rnd(e.state.doc.content.size - 1);
      const $at = e.state.doc.resolve(at);
      if (!$at.parent.isTextblock) continue;
      const tr = e.state.tr;
      if (rnd(3) && at < $at.end()) tr.delete(at, at + 1);
      else tr.insertText(["=", "==", "a", " ", "b"][rnd(5)]!, at);
      e.view.dispatch(tr);
      const fresh = new Editor({ extensions: [...noteExtensions(), ...noteTools()], content: e.getJSON() });
      expect(marks(e)).toBe(marks(fresh));
      fresh.destroy();
    }
  });
});

describe("Enter in the name of a kept file", () => {
  const href = `/api/notes/files/${"a".repeat(64)}.pdf`;
  const chip = `[The plan.pdf](${href} "2 KB")`;
  const press = (e: Editor, mods: object = {}) => key(e, "Enter", mods, 13);
  it.each([["Enter", {}], ["Shift+Enter", { shiftKey: true }]])("%s goes on after the file, which stays one", (_n, mods) => {
    const e = open(`See ${chip} now`);
    select(e, "plan");
    e.commands.setTextSelection(e.state.selection.from + 2);
    press(e, mods);
    e.commands.insertContent("x");
    expect(md(e).split(chip)).toHaveLength(2);
    expect(md(e).split("/api/")).toHaveLength(2);
    expect(md(e)).toMatch(/^See \[The plan\.pdf\]\(\S+ "2 KB"\)\s*\\?\n+x/);
  });
  it("in a list too; with letters of the name selected nothing of it is lost", () => {
    const e = open(`- ${chip}`);
    select(e, "plan");
    press(e);
    expect(md(e)).toContain(`- ${chip}`);
    expect(e.state.doc.firstChild!.childCount).toBe(2);
  });
  it("before the name and in an ordinary link it is as always", () => {
    const e = open(`See ${chip}`);
    select(e, "The");
    e.commands.setTextSelection(e.state.selection.from);
    press(e);
    expect(e.state.doc.childCount).toBe(2);
    expect(e.state.doc.child(1).textContent).toBe("The plan.pdf");
    const f = open("[two words](https://e.org)");
    select(f, "words");
    f.commands.setTextSelection(f.state.selection.from);
    press(f);
    expect(f.state.doc.childCount).toBe(2);
  });
});

describe("signs while typing", () => {
  const type = (e: Editor, text: string) => {
    for (const c of text) {
      const { from, to } = e.state.selection;
      if (!e.view.someProp("handleTextInput", (f) => f(e.view, from, to, c, () => e.state.tr.insertText(c, from, to)))) e.view.dispatch(e.state.tr.insertText(c, from, to));
    }
  };
  it("a size or a part number stays as typed; quotes still curl", () => {
    const e = open("");
    type(e, 'Screen 1920x1080, AB12x34, 3 * 4, "so"');
    expect(e.state.doc.textContent).toBe("Screen 1920x1080, AB12x34, 3 * 4, “so”");
  });
});
