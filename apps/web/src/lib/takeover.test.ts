// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { afterComposition, moveCaret, moveDocPos, replaceFocusedText } from "./takeover";
import { useKeptField } from "./useKeptField";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const editor = new Editor({ extensions: [StarterKit] }); // one schema, as in the app: the same editor before and after
const docOf = (html: string) => (editor.commands.setContent(html), editor.state.doc);
const at = (d: ReturnType<typeof docOf>, pos: number) => d.textBetween(0, pos, "\n");

it("keeps a caret beside its words", () => {
  expect(moveCaret("alpha", "new\nalpha", 5)).toBe(9);
  expect(moveCaret("alpha\nbeta", "alpha\nbeta\nmore", 2)).toBe(2);
  const old = docOf("<p>first</p><p>alpha</p>");
  const next = docOf("<p>added</p><p>first, longer</p><p>alpha</p><p>below</p>");
  expect(at(next, moveDocPos(old, next, old.content.size - 1))).toBe("added\nfirst, longer\nalpha");
});

it("a kept field waits for a composition, then takes the text over with the caret beside its words", async () => {
  vi.useFakeTimers();
  function Field({ server }: { server: string }) {
    const f = useKeptField("task.notes", "takeover", server);
    return createElement("textarea", { ref: f.ref, value: f.value, onChange: (e: { target: { value: string } }) => f.change(e.target.value) });
  }
  const host = document.body.appendChild(document.createElement("div"));
  const root = createRoot(host);
  act(() => root.render(createElement(Field, { server: "alpha" })));
  const box = host.querySelector("textarea")!;
  box.focus();
  box.setSelectionRange(2, 2);
  act(() => void box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true })));
  act(() => root.render(createElement(Field, { server: "new alpha" })));
  expect(box.value).toBe("alpha");
  act(() => {
    box.dispatchEvent(new CompositionEvent("compositionend", { bubbles: true }));
    vi.advanceTimersByTime(100);
  });
  expect(box.value).toBe("new alpha");
  expect(box.selectionStart).toBe(6);
  expect(afterComposition(() => undefined)).toBe(false);
  act(() => root.unmount());
  vi.useRealTimers();
});

const p = (...lines: string[]) => lines.map((l) => `<p>${l}</p>`).join("");
/** Where the caret lands from the end of the n-th line of `before` (0 first): which line of `after`, counted. */
function lineAfter(before: string[], n: number, after: string[]) {
  const old = docOf(p(...before));
  const next = docOf(p(...after));
  const pos = before.slice(0, n + 1).reduce((sum, l) => sum + l.length + 2, 0) - 1;
  return next.resolve(moveDocPos(old, next, pos)).index(0);
}

it("tells lines that read the same apart", () => {
  const items = ["item", "item", "item"];
  expect(lineAfter(items, 2, ["new one", "new two", ...items])).toBe(4);
  expect(lineAfter(items, 2, ["new one", "new two", ...items, "below"])).toBe(4); // changed above and below at once
  expect(lineAfter(items, 1, [...items, "below"])).toBe(1);
});

it("does not wait for ever on a composition whose field is taken off the page", () => {
  vi.useFakeTimers();
  const box = document.body.appendChild(document.createElement("textarea"));
  box.dispatchEvent(new CompositionEvent("compositionstart", { bubbles: true }));
  const then = vi.fn();
  expect(afterComposition(then)).toBe(true);
  box.remove(); // no compositionend comes
  vi.advanceTimersByTime(500);
  expect(then).toHaveBeenCalledOnce();
  expect(afterComposition(then)).toBe(false);
  vi.useRealTimers();
});

it("leaves a number field and any field but the one given alone", () => {
  const number = document.body.appendChild(document.createElement("input"));
  number.type = "number";
  number.focus();
  expect(() => replaceFocusedText(number, "", "hello")).not.toThrow();
  expect(number.value).toBe("");
  const other = document.body.appendChild(document.createElement("input"));
  const mine = document.body.appendChild(document.createElement("input"));
  other.focus();
  replaceFocusedText(mine, "", "hello");
  expect(other.value).toBe("");
  number.remove();
  other.remove();
  mine.remove();
});

it("keeps the caret in its line when lines are added above and below at once", () => {
  const old = "one\ntwo\nthree";
  const next = "above\none\ntwo\nthree\nbelow";
  expect(moveCaret(old, next, 6)).toBe(12); // "tw|o"
  expect(moveCaret("x\nsame\ny\nsame", "top\nx\nsame\ny\nsame\nend", 11)).toBe(15); // the second of two alike
  expect(moveCaret("ab\ncd", "ab\ncdX", 5)).toBe(5); // its own line changed: by what changed around it
});

it("keeps the caret on its empty line, at the end of a box that was empty, and by its own line when that occurs again", () => {
  expect(moveCaret("one\n\ntwo", "above\none\n\ntwo\nbelow", 4)).toBe(10);
  expect(moveCaret("", "from elsewhere", 0)).toBe(14);
  expect(moveCaret("head\nsame\ntail", "same\nnew\nhead\nsame\ntail\nend", 7)).toBe(16);
});
