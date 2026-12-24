// @vitest-environment jsdom
import { afterEach, expect, it, vi } from "vitest";

vi.mock("sonner", () => ({ toast: Object.assign(vi.fn(), { error: vi.fn() }) }));
import { elsewhere, fieldCaret, insertWords, mayTakeWords } from "./fields";

const make = (html: string) => {
  document.body.innerHTML = html;
  return document.body.querySelector<HTMLElement>("#f")!;
};
afterEach(() => {
  document.body.innerHTML = "";
  location.hash = "";
});

it.each([
  ['<input id="f">'],
  ['<input id="f" type="text">'],
  ['<input id="f" type="search">'],
  ['<textarea id="f"></textarea>'],
  ['<div id="f" contenteditable="true">x</div>'],
  ['<div contenteditable=""><p id="f">x</p></div>'],
])("may take words: %s", (html) => expect(mayTakeWords(make(html))).toBe(true));

it.each([
  ['<input id="f" type="password">'],
  ['<input id="f" type="number">'],
  ['<input id="f" type="date">'],
  ['<input id="f" type="time">'],
  ['<input id="f" type="email">'],
  ['<input id="f" type="checkbox">'],
  ['<input id="f" inputmode="numeric">'],
  ['<input id="f" autocomplete="one-time-code">'],
  ['<input id="f" autocomplete="current-password">'],
  ['<input id="f" readonly>'],
  ['<input id="f" disabled>'],
  ['<fieldset disabled><textarea id="f"></textarea></fieldset>'],
  ['<textarea id="f" readonly></textarea>'],
  ['<textarea id="f" aria-readonly="true"></textarea>'],
  ['<div data-no-voice><input id="f"></div>'],
  ['<input id="f" data-no-voice>'],
  ['<div class="share-shell"></div><input id="f">'],
  ['<div id="f" contenteditable="false">x</div>'],
  ['<button id="f">x</button>'],
])("never takes words: %s", (html) => expect(mayTakeWords(make(html))).toBe(false));

it("nothing on the Vault page takes words", () => {
  location.hash = "#/vault";
  expect(mayTakeWords(make('<input id="f">'))).toBe(false);
});

it("words go in at the cursor with the space typing would have, and the field is told", () => {
  const el = make('<input id="f" value="Call Ana today">') as HTMLInputElement;
  const heard = vi.fn();
  el.addEventListener("input", heard);
  el.setSelectionRange(8, 8);
  expect(insertWords(el, "and\nBo")).toBe(true);
  expect(el.value).toBe("Call Ana and Bo today");
  expect(el.selectionStart).toBe(15);
  expect(heard).toHaveBeenCalled();
});

it("a field too short for them keeps its text; one that is gone or became a password refuses", () => {
  const el = make('<input id="f" maxlength="10" value="abc">') as HTMLInputElement;
  el.setSelectionRange(3, 3);
  expect(insertWords(el, "defghijklm")).toBe(false);
  expect(el.value).toBe("abc");
  el.type = "password";
  expect(insertWords(el, "de")).toBe(false);
  el.remove();
  expect(insertWords(el, "de")).toBe(false);
  expect(fieldCaret(el)).toBe(null);
});

it("another field with the focus is 'elsewhere'; the sign is not", () => {
  const el = make('<input id="f"><input id="g"><div data-voice-control><textarea id="s"></textarea></div>') as HTMLInputElement;
  el.focus();
  const at = fieldCaret(el);
  document.getElementById("g")!.focus();
  expect(elsewhere(el)).toBe(true);
  expect(fieldCaret(el)).not.toBe(at);
  document.getElementById("s")!.focus();
  expect(elsewhere(el)).toBe(false);
});
