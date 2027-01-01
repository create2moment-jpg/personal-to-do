// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { ACTIONS, FIXED_KEYS } from "./actions";
import { isBinding, keyText, refused, stepsOf } from "./keys";
import { actionWithCombo, appAction, bindingOf, changeTo, clashesOf, isChanged, keysOf, pressed, setOverrides, setRecording } from "./keymap";

const mods = { ctrlKey: false, altKey: false, shiftKey: false, metaKey: false };
function press(key: string, code = "", more: Partial<KeyboardEventInit> & { altGr?: boolean; target?: Element } = {}) {
  const { altGr, target, ...init } = more;
  const e = new KeyboardEvent("keydown", { key, code, bubbles: true, ...init });
  if (altGr) Object.defineProperty(e, "getModifierState", { value: (k: string) => k === "AltGraph" });
  (target ?? document.body).dispatchEvent(e);
  return e;
}

beforeEach(() => {
  setOverrides({});
  press("Escape"); // no first key waiting from the test before
  document.body.innerHTML = "";
});

describe("the one list", () => {
  it("has unique ids and labels, and every default is a key that is written rightly", () => {
    expect(new Set(ACTIONS.map((a) => a.id)).size).toBe(ACTIONS.length);
    expect(new Set(ACTIONS.map((a) => a.label)).size).toBe(ACTIONS.length);
    for (const k of [...ACTIONS, ...FIXED_KEYS].flatMap((a) => a.keys)) expect(isBinding(k), k).toBe(true);
  });
  it("keeps the keys the app has had", () => {
    const had: Record<string, string> = {
      "app.palette": "Ctrl K", "app.search": "/", "app.capture": "C", "app.scratch": "Alt P", "app.scratch2": "Ctrl + key left of 1", "app.help": "?",
      "app.sidebar": "[", "app.dock": "]", "app.week-focus": "\\", "app.share": "Alt Shift V", "app.small": "Alt Shift W", "app.zoom-in": "Ctrl Alt =",
      "go.today": "G T", "go.settings": "G S", "task.done": "X", "board.tool.pen": "P", "board.slides": "Shift F", "vault.new": "Alt N", "note.version": "Ctrl S",
    };
    for (const [id, text] of Object.entries(had)) expect(keyText(bindingOf(id)), id).toBe(text);
  });
  it("no two defaults in the same place clash", () => {
    for (const a of ACTIONS) for (const k of a.keys) expect(clashesOf(a.id, k), `${a.id} ${k}`).toEqual([]);
  });
});

describe("comparing by what is typed (German and other layouts)", () => {
  it("takes / ? [ \\ however they are typed", () => {
    expect(pressed(press("/", "Digit7", { shiftKey: true }), "app.search")).toBe(true);
    expect(pressed(press("?", "Minus", { shiftKey: true }), "app.help")).toBe(true);
    expect(pressed(press("[", "Digit8", { altGr: true, ctrlKey: true, altKey: true }), "app.sidebar")).toBe(true);
    expect(pressed(press("[", "Digit8", { ctrlKey: true, altKey: true }), "app.sidebar")).toBe(true); // Windows without the AltGraph state
    expect(pressed(press("\\", "Minus", { altGr: true }), "app.week-focus")).toBe(true);
  });
  it("AltGr typing a character is not a Ctrl+Alt shortcut", () => {
    expect(stepsOf({ key: "}", code: "Digit0", ...mods, ctrlKey: true, altKey: true, getModifierState: () => true })).toEqual(["}"]);
  });
  it("takes Alt combinations by the key, whatever it types", () => {
    expect(pressed(press("π", "KeyP", { altKey: true }), "app.scratch")).toBe(true);
    expect(pressed(press("√", "KeyV", { altKey: true, shiftKey: true }), "app.share")).toBe(true);
    expect(pressed(press("+", "NumpadAdd", { ctrlKey: true, altKey: true }), "app.zoom-in")).toBe(true);
  });
  it("counts Ctrl and ⌘ as one, and Ctrl+key left of 1 only with Ctrl", () => {
    expect(pressed(press("k", "KeyK", { metaKey: true }), "app.palette")).toBe(true);
    expect(pressed(press("^", "Backquote", { ctrlKey: true }), "app.scratch2")).toBe(true);
    expect(pressed(press("<", "Backquote", { metaKey: true }), "app.scratch2")).toBe(false);
  });
  it("Shift with a letter is the letter, unless it has a key of its own", () => {
    expect(pressed(press("C", "KeyC", { shiftKey: true }), "app.capture")).toBe(true);
    expect(pressed(press("F", "KeyF", { shiftKey: true }), "board.tool.frame")).toBe(false);
    expect(pressed(press("F", "KeyF", { shiftKey: true }), "board.slides")).toBe(true);
    expect(pressed(press("!", "Digit1", { shiftKey: true }), "board.fit")).toBe(true); // what a US keyboard sends
  });
});

describe("never while something is being written", () => {
  it("a key without Ctrl or Alt is left to the field, the editor and composing; one with them still works", () => {
    const input = document.body.appendChild(document.createElement("input"));
    expect(pressed(press("c", "KeyC", { target: input }), "app.capture")).toBe(false);
    expect(pressed(press("c", "KeyC", { isComposing: true }), "app.capture")).toBe(false);
    expect(pressed(press("k", "KeyK", { ctrlKey: true, target: input }), "app.palette")).toBe(true);
    setOverrides({ "app.palette": "q" });
    expect(pressed(press("q", "KeyQ", { target: input }), "app.palette")).toBe(false);
  });
});

describe("two-step keys", () => {
  it("g then v goes to reviews, and g then c is not also capture", () => {
    press("g", "KeyG");
    expect(appAction(press("v", "KeyV"), (a) => a.id.startsWith("go."))?.id).toBe("go.reviews");
    press("g", "KeyG");
    expect(appAction(press("c", "KeyC"), () => true)?.id).toBe("go.career");
    press("Escape");
    expect(appAction(press("v", "KeyV"), (a) => a.id.startsWith("go."))).toBeUndefined();
  });
  it("a modifier in between does not break it, a g typed into a field does not start it", () => {
    setOverrides({ "cmd.tidy": "q ?" });
    press("q", "KeyQ");
    press("Shift", "ShiftLeft", { shiftKey: true });
    expect(pressed(press("?", "Minus", { shiftKey: true }), "cmd.tidy")).toBe(true);
    press("g", "KeyG", { target: document.body.appendChild(document.createElement("input")) });
    expect(pressed(press("t", "KeyT"), "go.today")).toBe(false);
  });
});

describe("the owner's keys", () => {
  it("replace the default; no key is no key", () => {
    setOverrides({ "app.capture": "q", "app.help": "" });
    expect(pressed(press("q", "KeyQ"), "app.capture")).toBe(true);
    expect(pressed(press("c", "KeyC"), "app.capture")).toBe(false);
    expect(keysOf("app.help")).toEqual([]);
    expect(isChanged("app.capture")).toBe(true);
    expect(changeTo("app.capture", "c")).toEqual({ "app.capture": null });
  });
  it("a damaged, refused or unknown entry falls back to the default", () => {
    setOverrides({ "app.capture": 7, "app.help": "Mod+w", "app.search": "a b c", "go.today": "Hyper+x", "no.such": "q" });
    expect([bindingOf("app.capture"), bindingOf("app.help"), bindingOf("app.search"), bindingOf("go.today")]).toEqual(["c", "?", "/", "g t"]);
    setOverrides("broken");
    expect(bindingOf("app.capture")).toBe("c");
  });
  it("nothing is an action while a new key is being recorded", () => {
    setRecording(true);
    expect(pressed(press("c", "KeyC"), "app.capture")).toBe(false);
    setRecording(false);
  });
});

describe("refused", () => {
  it.each(["Escape", "Tab", "Enter", "ArrowUp", "Mod+w", "Mod+t", "Mod+l", "Mod+1", "Mod+c", "Mod+Shift+n", "F5", "Alt+ArrowLeft", "Alt+F4", "Alt+KeyD", "Mod+Alt+KeyT", "g Enter"])("%s, with a reason", (k) => {
    expect(refused(k)).toEqual(expect.any(String));
  });
  it.each(["q", "?", "g v", "Mod+k", "Mod+Shift+u", "Alt+Shift+KeyG", "Mod+Alt+Equal", "F2"])("not %s", (k) => expect(refused(k)).toBeNull());
});

describe("conflicts", () => {
  const ids = (id: string, k: string, layouts = [{ name: "Deep work", combo: "Alt+Shift+Digit1" }]) => clashesOf(id, k, layouts).map((c) => c.id);
  it("names the other action in the same place, also over the first step of two", () => {
    expect(ids("app.capture", "?")).toEqual(["app.help"]);
    expect(ids("app.capture", "g")).toContain("go.today");
    expect(ids("go.today", "c x")).toEqual(["app.capture"]);
    expect(ids("board.tool.pen", "c")).toEqual(["app.capture"]); // app keys work on a board too
  });
  it("not between places that are never both there", () => {
    expect(ids("present.grid", "q")).toEqual([]);
    expect(ids("vault.new", "n")).toEqual([]); // "board: new sticky" is n
  });
  it("knows the editor's fixed keys and the layouts'", () => {
    expect(clashesOf("app.palette", "Mod+u")).toMatchObject([{ kind: "fixed", label: "Note: underline" }]);
    expect(clashesOf("app.capture", "Alt+Shift+Digit1", [{ name: "Deep work", combo: "Alt+Shift+Digit1" }])).toMatchObject([{ kind: "layout" }]);
    expect(actionWithCombo("Alt+Shift+KeyV")).toContain("Share view");
    expect(actionWithCombo("Alt+Shift+Digit1")).toBeNull();
  });
  it("a default comes back freely unless another was given it", () => {
    setOverrides({ "app.capture": "q", "app.help": "c" });
    expect(ids("app.capture", "c")).toEqual(["app.help"]);
  });
});
