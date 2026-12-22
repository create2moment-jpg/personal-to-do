// @vitest-environment jsdom
// Folding is a way of looking at a note: it never touches the text, and nothing the person writes or sees may vanish because of it.
import { Editor } from "@tiptap/core";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { guardMarkdown } from "../../lib/noteGuard";
import { CORPUS, CORPUS_QA3, CORPUS_QA4 } from "../../lib/noteCorpus";
import { noteExtensions } from "../../lib/noteMarkdown";
import { chunks, move, place, remove, serializerOf, turnInto, unitAt } from "./blockModel";
import { foldablesOf, foldAll, foldedSpans, foldingStorage, foldKey, type LostFold, openAt, setFolds } from "./folding";
import { noteTools } from "./noteTools";
import { isBack, putFoldBack } from "./undoDelete";
import { askHeading, findPlace, takeHeading } from "./reveal";
import { SLASH_COMMANDS } from "../noteBlocks";

let updates = 0;
const editors: Editor[] = [];
beforeEach(() => {
  updates = 0;
  localStorage.clear();
});
afterEach(() => editors.splice(0).forEach((e) => e.destroy()));
const open = (text: string, note: { id: string; locked?: boolean } | null = { id: "n1" }) => {
  const e = new Editor({ extensions: [...noteExtensions(), ...noteTools(note)], content: guardMarkdown(text), onUpdate: () => void updates++ });
  editors.push(e);
  return e;
};
const md = (e: Editor) => (e.storage as { markdown: { getMarkdown: () => string } }).markdown.getMarkdown().trimEnd();
const at = (e: Editor, text: string) => {
  let pos = -1;
  e.state.doc.descendants((n, p) => {
    if (pos < 0 && n.isTextblock && n.textContent.includes(text)) pos = p + 1 + n.textContent.indexOf(text);
    return pos < 0;
  });
  return pos;
};
/** What can be read on the screen: the text that is in no folded part. */
const seen = (e: Editor) => {
  const spans = foldedSpans(e.state);
  const out: string[] = [];
  e.state.doc.descendants((n, p) => void (n.isText && !spans.some((s) => p >= s.from && p < s.to) && out.push(n.text!)));
  return out.join("|");
};
const fold = (e: Editor, text: string, on = true) => {
  const pos = at(e, text);
  const f = foldablesOf(e.state).filter((x) => x.pos < pos && pos <= x.head).pop()!;
  e.view.dispatch(setFolds(e.state, [[f.pos, on]]));
};
const unit = (e: Editor, text: string) => unitAt(e.state.doc, at(e, text), foldedSpans(e.state))!;
const key = (e: Editor, k: string, code: number, mods: object = {}) => e.view.someProp("handleKeyDown", (f) => f(e.view, new KeyboardEvent("keydown", { key: k, keyCode: code, ...mods } as KeyboardEventInit)));

const NOTE = "intro\n\n# One\n\na\n\n## Sub\n\nb\n\n- c\n- d\n\n# Two\n\ne\n\n> [!tip]- Hint\n> first\n>\n> second\n\nend";

describe("what folds", () => {
  it("everything under a heading up to the next one of its level or higher, and what is under a toggle's line", () => {
    const e = open(NOTE);
    expect(foldablesOf(e.state).map((f) => [f.kind, f.count, f.folded])).toEqual([["heading", 4, false], ["heading", 2, false], ["heading", 3, false], ["toggle", 2, true]]);
    expect(seen(e)).toBe("intro|One|a|Sub|b|c|d|Two|e|[!tip]- Hint|end");
    fold(e, "Sub");
    expect(seen(e)).toBe("intro|One|a|Sub|Two|e|[!tip]- Hint|end");
    fold(e, "One");
    expect(seen(e)).toBe("intro|One|Two|e|[!tip]- Hint|end");
    fold(e, "One", false);
    expect(seen(e)).toContain("a|Sub|Two"); // the one inside is as it was left
    e.view.dispatch(foldAll(e.state, false));
    expect(seen(e)).toBe("intro|One|a|Sub|b|c|d|Two|e|[!tip]- Hint|first|second|end");
  });
  it("`+` starts open, headings and callouts with nothing under them have nothing to fold", () => {
    expect(foldablesOf(open("> [!note]+ Open\n> text").state).map((f) => f.folded)).toEqual([false]);
    expect(foldablesOf(open("# A\n\n# B\n\n> [!note]- only\n\n> [!note] plain\n> text").state).filter((f) => f.count).map((f) => f.kind)).toEqual(["heading"]);
  });
  it("hidden blocks stay in the page, marked for the browser's search, and its find opens them", () => {
    const e = open(NOTE);
    fold(e, "One");
    const p = [...e.view.dom.querySelectorAll("p")].find((x) => x.textContent === "b")!;
    expect(p.getAttribute("hidden")).toBe("until-found");
    p.dispatchEvent(new Event("beforematch", { bubbles: true }));
    expect(seen(e)).toContain("|b|");
  });
});

describe("the note's text is never touched", () => {
  it("folding and unfolding everything in every sample changes no document, no Markdown, and saves nothing", () => {
    const all = { NOTE, ...CORPUS, ...CORPUS_QA3, ...CORPUS_QA4 };
    let folds = 0;
    for (const [name, src] of Object.entries(all)) {
      if (src.length > 6000) continue;
      const e = open(src, { id: name });
      const doc = e.state.doc;
      const out = md(e);
      folds += foldablesOf(e.state).length;
      e.view.dispatch(foldAll(e.state, true));
      expect(e.state.doc, name).toBe(doc);
      expect(md(e), name).toBe(out);
      e.view.dispatch(foldAll(e.state, false));
      expect(e.state.doc, name).toBe(doc);
      editors.pop()!.destroy();
    }
    expect(folds).toBeGreaterThan(50);
    expect(updates).toBe(0); // onUpdate is what saves
  });
  it("is no Undo step", () => {
    const e = open(NOTE);
    e.commands.insertContentAt(1, { type: "text", text: "X" });
    fold(e, "One");
    e.commands.undo();
    expect(md(e)).toBe(md(open(NOTE)));
  });
});

describe("nothing disappears on someone", () => {
  it("the cursor opens what it goes into; a selection over all of it does not", () => {
    const e = open(NOTE);
    fold(e, "One");
    e.commands.setTextSelection(at(e, "b"));
    expect(seen(e)).toContain("|b|");
    fold(e, "One");
    e.commands.setTextSelection({ from: 2, to: at(e, "Two") + 1 });
    expect(seen(e)).not.toContain("|b|");
    e.commands.setTextSelection({ from: 2, to: at(e, "b") });
    expect(seen(e)).toContain("|b|");
    e.view.dispatch(foldAll(e.state, true));
    e.commands.selectAll();
    expect(seen(e)).toBe("intro|One|Two"); // "end" is under Two
  });
  it("folding with the cursor inside puts it at the end of the visible line", () => {
    const e = open(NOTE);
    e.commands.setTextSelection(at(e, "b"));
    fold(e, "One");
    expect(e.state.selection.$from.parent.textContent).toBe("One");
    expect(seen(e)).toBe("intro|One|Two|e|[!tip]- Hint|end");
    e.commands.insertContent("!");
    expect(md(e)).toContain("# One!");
    expect(seen(e)).toBe("intro|One!|Two|e|[!tip]- Hint|end"); // still folded
  });
  it("an edit never hides what was visible", () => {
    const e = open("# A\n\na\n\n# B\n\nb");
    fold(e, "A");
    e.view.dispatch(remove(e.state, unit(e, "B"))!); // b now comes under A
    expect(seen(e)).toBe("A|a|b");
    const f = open("p\n\n# A\n\na", null);
    fold(f, "A");
    f.view.dispatch(place(f.state, unit(f, "p"), { kind: "block", pos: f.state.doc.content.size })!);
    expect(seen(f)).toBe("A|a|p");
  });
  it("Delete at the end of a folded line opens it instead of pulling hidden text in; Enter there opens it too", () => {
    const e = open("# A\n\nhidden\n\n# B");
    fold(e, "A");
    e.commands.setTextSelection(at(e, "A") + 1);
    expect(key(e, "Delete", 46)).toBe(true);
    expect(md(e)).toBe("# A\n\nhidden\n\n# B");
    expect(seen(e)).toBe("A|hidden|B");
    fold(e, "A");
    key(e, "Enter", 13);
    expect(seen(e)).toBe("A|hidden|B");
  });
  it("arrow keys step over a folded part, both ways", () => {
    const e = open("x\n\n# A\n\nhidden\n\nmore\n\n# B\n\nb");
    e.view.endOfTextblock = () => true; // no layout in this test
    fold(e, "A");
    e.commands.setTextSelection(at(e, "A") + 1);
    for (const [k, code] of [["ArrowRight", 39], ["ArrowDown", 40]] as const) {
      e.commands.setTextSelection(at(e, "A") + 1);
      expect(key(e, k, code)).toBe(true);
      expect(e.state.selection.$from.parent.textContent).toBe("B");
    }
    for (const [k, code] of [["ArrowLeft", 37], ["ArrowUp", 38]] as const) {
      e.commands.setTextSelection(at(e, "B"));
      expect(key(e, k, code)).toBe(true);
      expect(e.state.selection.$from.parent.textContent).toBe("A");
    }
    expect(seen(e)).toBe("x|A|B|b");
    fold(e, "B");
    e.commands.setTextSelection(at(e, "B") + 1);
    expect(key(e, "ArrowDown", 40)).toBe(true);
    expect(seen(e)).toBe("x|A|B"); // it is the end of the note: the cursor stays
  });
  it("Alt+Shift+F folds the section the cursor is in, and opens it again", () => {
    const e = open(NOTE);
    e.commands.setTextSelection(at(e, "b"));
    key(e, "F", 70, { altKey: true, shiftKey: true });
    expect(seen(e)).toContain("a|Sub|Two");
    key(e, "F", 70, { altKey: true, shiftKey: true });
    expect(seen(e)).toContain("Sub|b|c");
  });
});

describe("folded sections and the block actions", () => {
  it("a folded section moves as one, stays folded, and one Undo puts all of it back", () => {
    const e = open(NOTE);
    const before = md(e);
    fold(e, "One");
    const u = unit(e, "One");
    e.view.dispatch(move(e.state, u, 1, foldedSpans(e.state))!);
    expect(md(e)).toBe("intro\n\n# Two\n\n# One\n\na\n\n## Sub\n\nb\n\n- c\n- d\n\ne\n\n> [!tip]- Hint\n> first\n>\n> second\n\nend");
    expect(seen(e)).toContain("|b|"); // `e` came under One: visible text is not hidden by the move, so the section opened
    e.commands.undo();
    expect(md(e)).toBe(before);
    e.view.dispatch(foldAll(e.state, true));
    e.view.dispatch(move(e.state, unit(e, "One"), 1, foldedSpans(e.state))!);
    expect(md(e)).toMatch(/^intro\n\n# Two[^]*end\n\n# One[^]*- d$/);
    expect(seen(e)).toBe("intro|Two|One");
    expect(chunks(e.state.doc, foldedSpans(e.state)).length).toBe(3);
  });
  it("a folded section keeps its fold when it is deleted and brought back", () => {
    const e = open(NOTE);
    fold(e, "One");
    e.view.dispatch(remove(e.state, unit(e, "One"))!);
    expect(md(e)).not.toContain("## Sub");
    e.commands.undo();
    expect(md(e)).toContain("## Sub");
    expect(seen(e)).toBe("intro|One|Two|e|[!tip]- Hint|end");
  });
  it("Turn into a toggle: an ordinary foldable callout, open while it is being written", () => {
    const e = open("Title line\nmore\n\nnext");
    e.view.dispatch(turnInto(e.state, unit(e, "Title"), "toggle", serializerOf(e))!);
    expect(md(e)).toBe("> [!note]- Title line\n>\n> more\n\nnext");
    expect(seen(e)).toContain("more");
    fold(e, "Title");
    e.view.dispatch(turnInto(e.state, unit(e, "Title"), "text", serializerOf(e))!);
    expect(md(e)).toBe("Title line\n\nmore\n\nnext");
    expect(seen(e)).toContain("more");
  });
  it("the Toggle of the / menu starts open with its name selected", () => {
    const e = open("");
    SLASH_COMMANDS.find((c) => c.id === "toggle")!.run(e);
    const { from, to } = e.state.selection;
    expect(e.state.doc.textBetween(from, to)).toBe("Toggle");
    e.commands.insertContent("Name");
    expect(md(e)).toContain("> [!note]- Name");
    expect(foldablesOf(e.state).map((f) => f.folded)).toEqual([false]);
  });
});

describe("remembered in this browser only", () => {
  it("comes back when the note is opened again, also after changes above it, and keeps no text", () => {
    const e = open(NOTE);
    fold(e, "Sub");
    e.commands.insertContentAt(0, { type: "paragraph", content: [{ type: "text", text: "new" }] });
    fold(e, "Hint", false);
    const again = open(`new\n\n${NOTE}`);
    expect(seen(again)).toBe("new|intro|One|a|Sub|Two|e|[!tip]- Hint|first|second|end");
    expect(localStorage.getItem("ppos-note-folds")).toMatch(/^\{"n1":\{("[a-z0-9]+":[01],?)+\}\}$/);
    fold(again, "Sub", false);
    fold(again, "Hint");
    expect(localStorage.getItem("ppos-note-folds")).toBe("{}"); // as it starts: nothing to keep
  });
  it("stays while the stored note is loaded into the open editor", () => {
    const e = open(NOTE);
    fold(e, "One");
    e.commands.setContent(guardMarkdown(`${NOTE}\n\nwritten elsewhere`), false);
    expect(seen(e)).toBe("intro|One|Two|e|[!tip]- Hint|end|written elsewhere");
  });
  it("leaves no trace of a locked note, and survives a broken or full store", () => {
    const e = open(NOTE, { id: "secret", locked: true });
    fold(e, "One");
    expect(localStorage.getItem("ppos-note-folds")).toBeNull();
    localStorage.setItem("ppos-note-folds", "[broken");
    fold(open(NOTE), "One");
    expect(JSON.parse(localStorage.getItem("ppos-note-folds")!)).toHaveProperty("n1");
  });
});

describe("links to headings reach folded text", () => {
  it("finds the heading as links write it, and opens what is over it", () => {
    const e = open("# One\n\n## What's *next*: a plan\n\nx\n\nmarked line ^ref1\n\n# Two");
    e.view.dispatch(foldAll(e.state, true));
    const pos = findPlace(e, "What's next a plan")!;
    e.view.dispatch(openAt(e.state, pos)!);
    expect(seen(e)).toContain("next");
    expect(seen(e)).not.toContain("|x|"); // its own section stays folded
    expect(findPlace(e, "^ref1")).toBe(at(e, "marked line") - 1);
    expect(findPlace(e, "nowhere")).toBeNull();
  });
  it("waits for the right note", () => {
    askHeading("My Note", "Part");
    expect(takeHeading("Other")).toBeNull();
    expect(takeHeading("my  note")).toBe("Part");
    expect(takeHeading("my note")).toBeNull();
  });
});

describe("folded text that is deleted", () => {
  const lost = (e: Editor) => {
    const out: LostFold[] = [];
    foldingStorage(e)!.lost = (l) => void out.push(l);
    return out;
  };
  it("is said, with its number of blocks, and comes back whole, also after more typing", () => {
    const e = open("# A\n\nh1\n\n- h2\n- h3\n\n# B\n\nb");
    const got = lost(e);
    fold(e, "A");
    e.view.dispatch(e.state.tr.insertText("X", at(e, "A"), at(e, "B") + 1));
    expect(md(e)).toBe("# X\n\nb");
    expect(got.map((g) => g.count)).toEqual([2]);
    const maps = e.state.tr.mapping;
    const more = e.state.tr.insertText("yz", 2);
    maps.appendMapping(more.mapping);
    e.view.dispatch(more);
    e.view.dispatch(putFoldBack(e.state.tr, got[0]!, maps));
    expect(md(e)).toBe("# Xyz\n\n# A\n\nh1\n\n- h2\n- h3\n\nb");
  });
  it("a toggle comes back as a toggle; deleting everything tells all of it", () => {
    const e = open("x\n\n> [!note]- T\n> one\n>\n> two\n\ny\n\n# H\n\nz");
    const got = lost(e);
    fold(e, "H");
    e.commands.selectAll();
    e.commands.deleteSelection();
    expect(got.map((g) => g.count)).toEqual([3]);
    e.view.dispatch(putFoldBack(e.state.tr, got[0]!, e.state.tr.mapping));
    expect(md(e)).toContain("> [!note]- T\n> one\n>\n> two");
    expect(md(e)).toContain("# H\n\nz");
  });
  it("is not said for what is still there, was visible, or was deleted by the menu, Undo or a reload", () => {
    const e = open("# A\n\nh1\n\n# B\n\nb");
    const got = lost(e);
    e.view.dispatch(e.state.tr.delete(at(e, "h1"), at(e, "B")));
    e.commands.undo();
    fold(e, "A");
    e.commands.insertContentAt(at(e, "B"), "new ");
    e.view.dispatch(move(e.state, unit(e, "A"), 1, foldedSpans(e.state))!);
    e.view.dispatch(remove(e.state, unit(e, "A"))!);
    e.commands.undo();
    e.commands.setContent("other", false);
    expect(got).toEqual([]);
  });
});

describe("an edit across toggles and callouts", () => {
  const join = (src: string, from: string, to: string) => {
    const e = open(src);
    e.view.dispatch(e.state.tr.insertText("X", at(e, from) + 2, at(e, to) + 2));
    return e;
  };
  it("never hides the rest of the callout that joins a folded toggle", () => {
    const e = join("> [!note]- Title\n> hidden\n\n> [!tip] Mind\n> visible body\n>\n> more", "Title", "Mind");
    expect(md(e)).toContain("visible body");
    expect(seen(e)).toContain("visible body");
    expect(seen(e)).toContain("more");
    const f = join("> [!note]- Title\n>\n> hidden\n\n> [!tip] Mind\n>\n> other", "Title", "Mind");
    expect(seen(f)).toContain("other");
  });
  it("leaves a toggle folded when only its visible line changes", () => {
    const e = open("> [!note]- Title\n> hidden\n>\n> more\n\nend");
    e.view.dispatch(e.state.tr.insertText("X", at(e, "Title") + 2));
    expect(seen(e)).toBe("[!note]- TiXtle|end");
  });
});

describe("the Undo message once the text is back", () => {
  it("knows that Ctrl+Z brought it back, also when the same text is in the note twice", () => {
    const e = open("# A\n\nsame\n\n# B\n\nsame");
    const out: LostFold[] = [];
    foldingStorage(e)!.lost = (l) => void out.push(l);
    fold(e, "A");
    e.view.dispatch(e.state.tr.insertText("X", at(e, "A"), at(e, "B")));
    const after = e.state.doc;
    const nodes = out[0]!.parts.flatMap((p) => p.content.content);
    expect(isBack(after, after, nodes)).toBe(false);
    e.view.dispatch(e.state.tr.insertText("typed", 2));
    expect(isBack(e.state.doc, after, nodes)).toBe(false);
    e.commands.undo();
    expect(isBack(e.state.doc, after, nodes)).toBe(true);
  });
});

describe("a toggle with nothing under it", () => {
  it("has its arrow after reopening: using it gives a line to write in, and the stored text is the same until something is written", () => {
    const e = open("> [!note]- Title");
    const before = md(e);
    expect(foldablesOf(e.state).map((f) => [f.count, f.folded])).toEqual([[0, false]]);
    e.view.dispatch(foldAll(e.state, true));
    expect(updates).toBe(0);
    e.commands.setTextSelection(at(e, "Title"));
    key(e, "F", 70, { altKey: true, shiftKey: true });
    expect(md(e)).toBe(before);
    expect(updates).toBe(0); // nothing to save yet
    e.commands.insertContent("body");
    expect(updates).toBe(1);
    expect(md(e)).toBe("> [!note]- Title\n>\n> body");
    expect(seen(e)).toContain("body");
    fold(e, "Title");
    expect(seen(e)).not.toContain("body");
  });
  it("opens for what Enter adds", () => {
    const e = open("> [!note]- Title");
    e.commands.setTextSelection(at(e, "Title") + 5);
    key(e, "Enter", 13);
    e.commands.insertContent("body");
    expect(md(e)).toBe("> [!note]- Title\n>\n> body");
    expect(seen(e)).toContain("body");
  });
});

describe("while typing", () => {
  it("what folds and what is hidden is always what a fresh look at the note would give", () => {
    const e = open(NOTE);
    fold(e, "Sub");
    const view = (x: Editor) => {
      const s = foldKey.getState(x.state)!;
      return JSON.stringify([s.list, s.hidden, s.decos.find().map((d) => [d.from, d.to, (d.spec as { key?: string }).key ?? ""]).sort()]);
    };
    let seed = 11;
    const rnd = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < 400; i++) {
      const p = 1 + rnd(e.state.doc.content.size - 1);
      const $p = e.state.doc.resolve(p);
      if (!$p.parent.isTextblock) continue;
      const tr = e.state.tr;
      if (rnd(3) === 0 && p < $p.end()) tr.delete(p, p + 1);
      else if (rnd(9) === 0) tr.split(p);
      else tr.insertText("ab ", p);
      e.view.dispatch(tr);
      const chosen = foldKey.getState(e.state)!.chosen;
      const fresh = new Editor({ extensions: [...noteExtensions(), ...noteTools(null)], content: e.getJSON() });
      fresh.view.dispatch(setFolds(fresh.state, foldablesOf(fresh.state).map((f) => [f.pos, chosen.get(f.pos) ?? f.start])));
      expect(view(e)).toBe(view(fresh));
      fresh.destroy();
    }
  });
});
