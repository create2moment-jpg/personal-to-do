import { describe, expect, it } from "vitest";
import { fillTemplate } from "./fillTemplate";

describe("fillTemplate", () => {
  const at = new Date("2026-11-03T09:05:00Z");

  it("fills the four placeholders in the workspace's zone and leaves other braces alone", () => {
    expect(fillTemplate("{{title}} on {{ Date }} at {{time}}, {{weekday}} {{other}} {{}} {x}", "Plan $& $1", at, "Asia/Kolkata")).toBe("Plan $& $1 on 2026-11-03 at 14:35, Tuesday {{other}} {{}} {x}");
    expect(fillTemplate("{{date}}", "t", at, "not a zone")).toMatch(/^2026-11-0[23]$/);
  });

  it("leaves code as it is (the same case as the server's test)", () => {
    const body = ["{{title}} `{{title}}` ``a ` {{title}}`` {{date}}", "```sh", "echo {{title}}", "```", "- item", "  ```", "  {{date}}", "  ```", "> ~~~", "> {{time}}", "> ~~~", "", "    {{weekday}} indented", "", "- list", "", "    {{title}} in the list", "after \\`{{title}}\\`"].join("\n");
    const want = ["T `{{title}}` ``a ` {{title}}`` D", "```sh", "echo {{title}}", "```", "- item", "  ```", "  {{date}}", "  ```", "> ~~~", "> {{time}}", "> ~~~", "", "    {{weekday}} indented", "", "- list", "", "    T in the list", "after \\`T\\`"].join("\n").replace(/T/g, "T").replace("D", "2026-11-03");
    expect(fillTemplate(body, "T", at, "UTC")).toBe(want);
  });
});
