import { describe, expect, it } from "vitest";
import { typedCount, withBack, without } from "./ownLines";

const COPY = "--- Conflict copy: what you typed here at 10:00, kept because this was changed elsewhere ---";

describe("the box of own lines", () => {
  it("drops only the confirmed lines; what was typed meanwhile stays where it is", () => {
    expect(without("one\nnew while writing\ntwo", ["one", "two"])).toBe("new while writing");
    expect(without("ask about leave", ["ask about"])).toBe("ask about leave");
    expect(without("one\n\n", ["one"])).toBe("");
  });
  it("takes lines back behind the newer ones, none doubled", () => {
    expect(withBack("", ["one", "two"])).toBe("one\ntwo");
    expect(withBack("newer\none", ["one", "two", "two"])).toBe("newer\none\ntwo");
    expect(withBack("one", ["one"])).toBe("one");
  });
  it("does not count the app's own line above a second text", () => {
    expect(typedCount(`one\n\n${COPY}\ntwo`)).toBe(2);
  });
});
