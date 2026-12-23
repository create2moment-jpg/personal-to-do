import { beforeEach, describe, expect, it, vi } from "vitest";
import { dropDraft, given, putDraft, readDrafts, sendKey, typedInBox } from "./saveInTurn";

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("window", { localStorage: { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) } });
});

describe("a quick-add box and its waiting texts", () => {
  it("does not take a waiting text for its own while the same words are typed on the way to more", () => {
    let box = { text: "", draft: null as string | null };
    putDraft("k", "Milk"); // failed, while this box was not given it
    for (const v of ["M", "Mi", "Mil", "Milk", "Milk ", "Milk two"]) box = typedInBox("k", box, v);
    expect(readDrafts("k")).toEqual(["Milk"]);
    expect(typedInBox("k", box, "")).toEqual({ text: "Milk", draft: "Milk" }); // sent: the waiting one is next
  });

  it("sends a waiting text again with the key of its first try, and a changed one with a new key", () => {
    const first = sendKey("k", "Milk");
    putDraft("k", "Milk", first);
    expect(sendKey("k", "Milk")).toBe(first);
    expect(sendKey("other", "Milk")).not.toBe(first);
    typedInBox("k", given("k"), "Milk two");
    expect(sendKey("k", "Milk two")).not.toBe(first);
    expect(sendKey("k", "Milk")).not.toBe(first); // gone with its text
    putDraft("k", "Eggs", "eggs-key");
    dropDraft("k", "Eggs"); // saved after all: the same words later are another task
    expect(sendKey("k", "Eggs")).not.toBe("eggs-key");
  });

  it("edits and removes the waiting text it was given", () => {
    putDraft("k", "Milk");
    let box = given("k");
    box = typedInBox("k", box, "Milk two");
    expect(readDrafts("k")).toEqual(["Milk two"]);
    expect(typedInBox("k", box, "")).toEqual({ text: "", draft: null });
    expect(readDrafts("k")).toEqual([]);
  });
});
