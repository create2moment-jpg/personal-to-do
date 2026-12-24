// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";
import { claimOutboxes, NoteSaver, setSecretNote, writeOutbox } from "./noteSaver";

const conflict = () => Object.assign(new Error("changed"), { status: 409 });

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
});

describe("a refused save", () => {
  it("is no conflict when the stored text is already mine", async () => {
    const saver = new NoteSaver<{ rev: number }>("c1", {
      send: () => Promise.reject(conflict()),
      stored: () => Promise.resolve({ rev: 5, body: "mine" }),
      onSaved: () => undefined,
    });
    saver.setRev({ rev: 1, body: "old" });
    saver.queue({ body: "mine" });
    expect(await saver.flush()).toBe(true);
    expect(saver.state).toBe("saved");
    expect(saver.revision).toBe(5);
    saver.dispose();
  });

  it("stays a conflict when the stored text is another", async () => {
    const saver = new NoteSaver<{ rev: number }>("c2", {
      send: () => Promise.reject(conflict()),
      stored: () => Promise.resolve({ rev: 5, body: "theirs" }),
      onSaved: () => undefined,
    });
    saver.setRev({ rev: 1, body: "old" });
    saver.queue({ body: "mine" });
    expect(await saver.flush()).toBe(false);
    expect(saver.state).toBe("conflict");
    saver.dispose();
  });
});

describe("a restored entry", () => {
  it("is reported saved only after a save really succeeds", async () => {
    let fail = true;
    const saver = new NoteSaver<{ rev: number }>("w1", { send: () => (fail ? Promise.reject(new Error("down")) : Promise.resolve({ rev: 2 })), onSaved: () => undefined });
    const done = vi.fn();
    saver.setRev({ rev: 1, body: "old" });
    saver.queue({ body: "typed" });
    saver.whenSaved(done);
    await saver.flush();
    expect(done).not.toHaveBeenCalled();
    fail = false;
    await saver.flush();
    expect(done).toHaveBeenCalledOnce();
    saver.dispose();
  });

  it("of this tab keeps its key when the note is locked (it is never copied to another)", () => {
    writeOutbox("s1", { pending: { body: "secret" }, at: 1 });
    const key = Object.keys(localStorage).find((k) => k.startsWith("ppos.note-outbox.s1."))!;
    setSecretNote("s1", true);
    const [r] = claimOutboxes("s1", { ownIsLeftover: true });
    expect(r?.key).toBe(key);
    expect(Object.keys(localStorage).filter((k) => k.startsWith("ppos.note-outbox."))).toEqual([key]);
    r?.done();
    setSecretNote("s1", false);
  });
});
