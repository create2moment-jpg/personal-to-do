// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import StarterKit from "@tiptap/starter-kit";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { afterComposition, moveCaret, moveDocPos } from "./takeover";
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
    return createElement("textarea", { value: f.value, onChange: (e: { target: { value: string } }) => f.change(e.target.value) });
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
