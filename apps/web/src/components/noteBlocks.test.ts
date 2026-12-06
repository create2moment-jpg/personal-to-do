import { describe, expect, it } from "vitest";
import { filterSlash, findAttachments, findEmbeds, section, slashQuery } from "./noteBlocks";

describe("note embeds", () => {
  it("finds ![[Note]] and ![[Note#Heading]], escaped or not, once each, never boards or plain links", () => {
    const body = "See ![[Plan]] and \\!\\[\\[Plan\\]\\] and ![[Plan#Risks|alias]] but not [[Other]] or ![[board:Q1]]";
    expect(findEmbeds(body)).toEqual([
      { title: "Plan", heading: null },
      { title: "Plan", heading: "Risks" },
    ]);
  });

  it("treats ![[file.png]] as an attachment, not a note to create", () => {
    expect(findEmbeds("![[diagram.png]] and ![[Plan]]")).toEqual([{ title: "Plan", heading: null }]);
    expect(findAttachments("![[diagram.png]] ![[a.PDF|x]] ![[Plan]]")).toEqual(["diagram.png", "a.PDF"]);
  });

  it("cuts out one section", () => {
    const md = "# Plan\nintro\n## Risks\n- late\n### Detail\nx\n## Next\ny";
    expect(section(md, "risks")).toBe("## Risks\n- late\n### Detail\nx");
    expect(section(md, "Missing")).toBeNull();
  });
});

describe("/ menu", () => {
  it("opens only on a slash that starts a word", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("Notes /hea")).toBe("hea");
    expect(slashQuery("and/or")).toBeNull();
    expect(slashQuery("https://x")).toBeNull();
    expect(slashQuery("/two words")).toBeNull();
  });

  it("ranks label prefixes first, then keywords", () => {
    expect(filterSlash("tab")[0]!.id).toBe("table");
    expect(filterSlash("todo").map((c) => c.id)).toContain("todo");
    expect(filterSlash("warn")[0]!.id).toBe("warning");
    expect(filterSlash("zzz")).toEqual([]);
  });

  it("offers diagrams and maths", () => {
    expect(filterSlash("diag")[0]!.id).toBe("diagram");
    expect(filterSlash("mermaid").map((c) => c.id)).toEqual(["diagram"]);
    expect(filterSlash("maths")[0]!.id).toBe("math-block");
    expect(filterSlash("inline")[0]!.id).toBe("math-inline");
    expect(filterSlash("latex").map((c) => c.id)).toEqual(["math-block", "math-inline"]);
  });
});
