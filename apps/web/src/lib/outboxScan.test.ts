// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { waitingOutboxes } from "./outboxScan";

const put = (key: string, pending: object) => localStorage.setItem(key, JSON.stringify({ pending, at: 1 }));
beforeEach(() => localStorage.clear());

describe("text waiting from an earlier session", () => {
  it("finds notes and pages with unsaved text in the outbox of a tab that is gone", () => {
    put("ppos.note-outbox.n1.deadtab", { body: "typed" });
    put("ppos.note-outbox.book:p1.deadtab", { body: "a prompt" });
    expect(waitingOutboxes()).toEqual([
      { id: "n1", kind: "note" },
      { id: "p1", kind: "page" },
    ]);
  });
  it("counts a note once, ignores empty entries, and leaves a live tab's text alone", () => {
    put("ppos.note-outbox.n1.a", { body: "x" });
    put("ppos.note-outbox.n1.b", { body: "y" });
    put("ppos.note-outbox.n2.a", {});
    put("ppos.note-outbox.n3.live", { body: "mine" });
    localStorage.setItem("ppos.tab-live.live", String(Date.now()));
    expect(waitingOutboxes().map((w) => w.id)).toEqual(["n1"]);
  });
});
