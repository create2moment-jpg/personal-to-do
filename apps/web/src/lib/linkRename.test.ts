import { describe, expect, it } from "vitest";
import { applyRenames, linkRename } from "./linkRename";

describe("a change that is only a rename of links", () => {
  it("is found, and made again on newer text", () => {
    const renames = linkRename("see [[board:a|a]] and [[Plan#x|the plan]]", "see [[board:Kitchen|Kitchen]] and [[Work#x|the plan]]");
    expect(renames).toEqual([["[[board:a|a]]", "[[board:Kitchen|Kitchen]]"], ["[[Plan#x|the plan]]", "[[Work#x|the plan]]"]]);
    expect(applyRenames("new words, see [[board:a|a]] [[board:a|a]]", renames!)).toBe("new words, see [[board:Kitchen|Kitchen]] [[board:Kitchen|Kitchen]]");
  });
  it("is nothing else", () => {
    expect(linkRename("a [[x]]", "b [[y]]")).toBeNull(); // the words changed too
    expect(linkRename("[[x|one]]", "[[x|two]]")).toBeNull(); // only the shown words
    expect(linkRename("[[x]] [[x]]", "[[y]] [[x]]")).toBeNull(); // one of two
    expect(linkRename("same [[x]]", "same [[x]]")).toBeNull();
  });
});
