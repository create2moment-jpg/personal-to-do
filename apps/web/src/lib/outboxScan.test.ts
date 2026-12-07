// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from "vitest";
import { NoteSaver, releaseSaver, saverFor, tabId } from "./noteSaver";
import { discardWaiting, dismissWaiting, waitingOutboxes } from "./outboxScan";

const put = (key: string, pending: object) => localStorage.setItem(key, JSON.stringify({ pending, at: 1 }));
beforeEach(() => localStorage.clear());

describe("text waiting from an earlier session", () => {
  it("finds notes and pages with unsaved text in the outbox of a tab that is gone", () => {
    put("ppos.note-outbox.n1.deadtab", { body: "typed" });
    put("ppos.note-outbox.book:p1.deadtab", { body: "a prompt" });
    expect(waitingOutboxes()).toMatchObject([
      { id: "n1", kind: "note", body: "typed", keys: ["ppos.note-outbox.n1.deadtab"] },
      { id: "p1", kind: "page", body: "a prompt" },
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

describe("this tab's own leftovers", () => {
  it("names a page this tab has no saver on (a reload while it was deleted elsewhere), not one it is still holding", () => {
    const me = tabId();
    localStorage.setItem(`ppos.tab-live.${me}`, String(Date.now()));
    put(`ppos.note-outbox.book:gone1.${me}`, { body: "typed before the reload" });
    expect(waitingOutboxes().map((w) => w.id)).toEqual(["gone1"]);
    saverFor("book:gone1", () => new NoteSaver("book:gone1", { send: async () => ({ rev: 1 }), onSaved: () => undefined }));
    expect(waitingOutboxes()).toEqual([]);
    releaseSaver("book:gone1");
  });
});

describe("naming waiting text", () => {
  it("carries the title the page had, for when the page no longer exists", () => {
    localStorage.setItem("ppos.note-outbox.book:p1.deadtab", JSON.stringify({ pending: { body: "x" }, label: "Weekly review prompt", at: 1 }));
    expect(waitingOutboxes()).toMatchObject([{ id: "p1", kind: "page", label: "Weekly review prompt" }]);
  });
});

describe("dismissing and discarding", () => {
  it("a dismissed entry stays quiet until its text changes, and keeps its text", () => {
    put("ppos.note-outbox.n1.deadtab", { body: "typed", title: "My note" });
    const [w] = waitingOutboxes();
    expect(w).toMatchObject({ title: "My note", body: "typed" });
    dismissWaiting(w!);
    expect(waitingOutboxes()).toEqual([]);
    expect(localStorage.getItem("ppos.note-outbox.n1.deadtab")).not.toBeNull();
    put("ppos.note-outbox.n1.deadtab", { body: "typed more", title: "My note" });
    expect(waitingOutboxes().map((x) => x.id)).toEqual(["n1"]);
  });
  it("a note's entries from several tabs are one item, and discarding removes all of them", () => {
    put("ppos.note-outbox.n1.a", { body: "x" });
    put("ppos.note-outbox.n1.b", { body: "y" });
    const [w] = waitingOutboxes();
    expect(w!.keys).toHaveLength(2);
    discardWaiting(w!);
    expect(waitingOutboxes()).toEqual([]);
  });
  it("keeps every tab's text apart, so none can be saved or removed unseen", () => {
    put("ppos.note-outbox.n1.a", { body: "from tab X" });
    put("ppos.note-outbox.n1.b", { body: "from tab Y" });
    const [w] = waitingOutboxes();
    expect(w!.entries.map((e) => e.body).sort()).toEqual(["from tab X", "from tab Y"]);
    discardWaiting({ keys: w!.entries.filter((e) => e.body === "from tab X").map((e) => e.key) });
    const [left] = waitingOutboxes();
    expect(left!.entries.map((e) => e.body)).toEqual(["from tab Y"]); // the other text is still waiting
  });
});
