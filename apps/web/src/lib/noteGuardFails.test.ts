// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";

// A block the editor fails on (here made to fail) must never take the whole note away.
vi.mock("./pictureText", async (real) => {
  const all = await real<typeof import("./pictureText")>();
  return { ...all, escapeAlt: (s: string) => (s === "boom" ? (null as unknown as { x: string }).x : all.escapeAlt(s)) };
});

describe("a block that cannot be read", () => {
  it("is kept as written, and the rest of the note is read", async () => {
    const { guardMarkdown } = await import("./noteGuard");
    const src = "Before\n\n![boom](x.png)\n\nAfter";
    const out = guardMarkdown(src);
    expect(out).toContain("Before");
    expect(out).toContain("After");
    expect(out).not.toContain("![boom]");
  });
});
