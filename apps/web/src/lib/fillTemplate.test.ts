import { describe, expect, it } from "vitest";
import { fillTemplate } from "./fillTemplate";

describe("fillTemplate", () => {
  it("fills the four placeholders and leaves other braces alone", () => {
    const at = new Date(2026, 10, 3, 9, 5);
    expect(fillTemplate("{{title}} on {{ Date }} at {{time}}, {{weekday}} {{other}} {{}} {x}", "Plan $& $1", at)).toBe("Plan $& $1 on 2026-11-03 at 09:05, Tuesday {{other}} {{}} {x}");
  });
});
