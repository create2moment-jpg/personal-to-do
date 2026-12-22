/** Text-safety rules of the Scratchpad saver, one test per way text was once at risk. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type Notice, ScratchStore } from "./scratchStore";
import { FakeServer, MemStorage } from "./scratchTestKit";

let ids = 0;
function make(server: FakeServer, storage: MemStorage | null = new MemStorage(), notices?: Notice[]) {
  const store = new ScratchStore({ api: server.api, storage, newId: () => `id${++ids}`, backoffMs: [100, 200] });
  if (notices) store.onNotice((n) => notices.push(n));
  return store;
}
async function run(ms = 50) {
  await vi.advanceTimersByTimeAsync(ms);
}
async function refresh(s: ScratchStore) {
  const p = s.refresh();
  await run(300);
  await p;
}
async function boot(s: ScratchStore) {
  const p = s.start();
  await run();
  await p;
}
const bodies = (s: ScratchStore) => s.getSnapshot().pads.map((p) => p.body);
const stored = (st: MemStorage) => [...st.data.values()].join("\n");

beforeEach(() => {
  vi.useFakeTimers();
  ids = 0;
});
afterEach(() => vi.useRealTimers());

describe("1. drafts belong to one window", () => {
  it("a clean window moving or closing a tab never touches another window's unsaved draft", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "base");
    await run(600);
    const b = make(server, st);
    await boot(b);
    server.down = true;
    a.setBody(id, "base + unsaved draft from A");
    await run(600);
    const other = b.newPad("second");
    b.move(other, 0);
    b.close(id);
    b.select(other);
    await run(600);
    expect(stored(st)).toContain("unsaved draft from A");
  });

  it("on load, differing unsaved drafts of one pad become separate pads", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "base");
    await run(600);
    const b = make(server, st);
    await boot(b);
    server.down = true;
    a.setBody(id, "draft A");
    b.setBody(id, "draft B");
    await run(600);
    server.down = false;
    const c = make(server, st);
    await boot(c);
    await run(5000);
    const all = [...bodies(c), ...server.texts()];
    expect(all).toEqual(expect.arrayContaining(["draft A", "draft B"]));
  });

  it("still reads the old single-slot record", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    st.setItem("ppos.scratch.pad.legacy1", JSON.stringify({ id: "legacy1", title: "", body: "from the old format", position: 1, rev: 0, baseBody: "", baseTitle: "", serverPosition: null, state: "open", syncedState: "deleted", dirtyAt: 1 }));
    const s = make(server, st);
    await boot(s);
    await run(1000);
    expect(bodies(s)).toContain("from the old format");
    expect(server.texts()).toContain("from the old format");
  });
});

describe("2. replies to archive / unarchive are not trusted blindly", () => {
  it("closing a pad that changed elsewhere takes the newer text, so a reopened pad cannot overwrite it", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "v1");
    await run(600);
    const row = server.pads.get(id)!; // another window saved v2
    row.body = "v2";
    row.rev += 1;
    row.updated_at = "other";
    s.close(id);
    await run(1000);
    await s.reopen(id);
    await run(1000);
    expect(bodies(s)).toContain("v2");
    s.setBody(id, "v2 + more from here");
    await run(1000);
    expect(server.pads.get(id)!.body).toBe("v2 + more from here");
    expect(server.texts()).not.toContain("v1-lost");
  });
});

describe("3. a restored older backup", () => {
  it("keeps both when the browser is ahead of the server", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "one");
    await run(600);
    const backup = server.backup();
    s.setBody(id, "two, typed after the backup");
    await run(600);
    server.restoreBackup(backup);
    await refresh(s);
    await run(3000);
    expect([...bodies(s), ...server.texts()]).toEqual(expect.arrayContaining(["one", "two, typed after the backup"]));
  });

  it("keeps both when the same revision number now holds other text", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "mine");
    await run(600);
    const row = server.pads.get(id)!;
    row.body = "theirs";
    row.updated_at = "restored-stamp"; // same rev, another history
    await refresh(s);
    await run(3000);
    expect([...bodies(s), ...server.texts()]).toEqual(expect.arrayContaining(["mine", "theirs"]));
  });

  it("a save based on a rev that now means other text is refused, not applied", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "mine");
    await run(600);
    const row = server.pads.get(id)!;
    row.body = "theirs";
    row.updated_at = "restored-stamp";
    s.setBody(id, "mine, edited");
    await run(3000);
    expect([...bodies(s), ...server.texts()]).toEqual(expect.arrayContaining(["theirs", "mine, edited"]));
  });

  it("pads missing from the server become drafts again instead of being deleted", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "only in the browser now");
    await run(600);
    server.restoreBackup(new Map());
    await refresh(s);
    await run(3000);
    expect(bodies(s)).toContain("only in the browser now");
    expect(server.texts()).toContain("only in the browser now");
  });

  it("a pad closed or deleted in another window is simply dropped here", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const keep = s.getSnapshot().activeId;
    s.setBody(keep, "keep");
    const gone = s.newPad("gone elsewhere");
    await run(600);
    server.pads.get(gone)!.archived_at = "x";
    server.pads.get(gone)!.rev++;
    await refresh(s);
    await run(100);
    expect(bodies(s)).toEqual(["keep"]);
  });
});

describe("4. a blank pad the person made stays", () => {
  it("refresh keeps a blank pad made with +, and the active tab", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    s.setBody(s.getSnapshot().activeId, "first");
    await run(600);
    const blank = s.newPad();
    await refresh(s);
    await run(100);
    expect(s.getSnapshot().activeId).toBe(blank);
    expect(s.getSnapshot().pads.map((p) => p.id)).toContain(blank);
    s.setBody(blank, "pasted after coming back");
    await run(600);
    expect(server.texts()).toContain("pasted after coming back");
  });

  it("the untouched automatic placeholder is dropped once the server shows pads", async () => {
    const server = new FakeServer();
    server.pads.set("srv", { id: "srv", title: "", body: "from the server", position: 1, created_at: "", updated_at: "2026-12-22T00:00:00.000000Z", archived_at: null, rev: 1 });
    const s = make(server);
    await boot(s);
    expect(bodies(s)).toEqual(["from the server"]);
  });

  it("a placeholder the person has used is kept", async () => {
    const server = new FakeServer();
    server.pads.set("srv", { id: "srv", title: "", body: "from the server", position: 1, created_at: "", updated_at: "2026-12-22T00:00:00.000000Z", archived_at: null, rev: 1 });
    const s = make(server);
    s.setBody(s.getSnapshot().activeId, "typed at once");
    await boot(s);
    expect(bodies(s)).toEqual(expect.arrayContaining(["typed at once", "from the server"]));
  });
});

describe("5. the page is going away", () => {
  it("sends a new pad and a big pad with keepalive, and does not cancel the normal save", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    s.setBody(s.getSnapshot().activeId, "new pad text");
    s.flushOnHide();
    await run(100);
    expect(server.log.some((l) => /^create .* keepalive/.test(l))).toBe(true);
    const id = s.getSnapshot().activeId;
    await run(600);
    s.setBody(id, "x".repeat(20_000));
    s.flushOnHide();
    await run(100);
    expect(server.log.some((l) => /^patch .* keepalive/.test(l))).toBe(true);
    await run(2000);
    expect(server.pads.get(id)!.body.length).toBe(20_000);
  });

  it("a pad whose text is neither saved nor kept on this computer is a risk on leaving", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    expect(s.atRisk).toBe(false);
    server.down = true;
    s.setBody(s.getSnapshot().activeId, "typed");
    expect(s.atRisk).toBe(false); // kept on this computer
    st.full = true;
    s.setBody(s.getSnapshot().activeId, "typed more");
    expect(s.atRisk).toBe(true);
  });
});

describe("6. a pad that cannot be saved stays visible", () => {
  it("closing it is refused", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "x");
    await run(600);
    server.tooLarge.add(id);
    s.setBody(id, "xx");
    await run(1000);
    expect(s.getSnapshot().status).toBe("error");
    expect(s.close(id)).toBe("refused");
    expect(bodies(s)).toContain("xx");
  });

  it("adopting a server pad over an unsaved local one keeps both", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "base");
    await run(600);
    server.down = true;
    s.setBody(id, "unsaved local");
    await run(500);
    s.adopt({ id, title: "", body: "server copy", position: 1, created_at: "", updated_at: "z", archived_at: null, rev: 9 });
    expect(bodies(s)).toEqual(expect.arrayContaining(["unsaved local", "server copy"]));
  });
});

describe("7. a lost reply is not a conflict", () => {
  it("the retry sees its own text and takes the revision", async () => {
    const server = new FakeServer();
    const notices: Notice[] = [];
    const s = make(server, new MemStorage(), notices);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "one");
    await run(600);
    server.loseReplies = 1;
    s.setBody(id, "one two");
    await run(430); // sent, answer lost
    s.setBody(id, "one two three"); // typing on before the retry
    await run(5000);
    expect(s.getSnapshot().pads).toHaveLength(1);
    expect(notices).toEqual([]);
    expect(s.getSnapshot().status).toBe("saved");
    expect(server.pads.get(id)!.body).toBe("one two three");
  });

  it("also after the page was reloaded in between", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "one");
    await run(600);
    server.loseReplies = 1;
    a.setBody(id, "one two");
    await run(500);
    const b = make(server, st);
    await boot(b);
    await run(5000);
    expect(b.getSnapshot().pads).toHaveLength(1);
  });
});

describe("7b. the page closes while a save is on its way", () => {
  /** What was typed first is being saved, more is typed, and the page is gone before the answer (`tells` = the browser says so first). */
  const cases = [
    { what: "a new pad", saved: false, tells: true },
    { what: "a new pad, no goodbye from the browser", saved: false, tells: false },
    { what: "a pad saved before", saved: true, tells: true },
    { what: "a pad saved before, no goodbye from the browser", saved: true, tells: false },
  ];
  it.each(cases)("$what: the next page goes on with one pad and all of the text", async ({ saved, tells }) => {
    // the next page opens before or after that save reaches the server
    for (const gap of [10, 1000]) {
      const server = new FakeServer();
      const st = new MemStorage();
      const a = make(server, st);
      await boot(a);
      const id = a.getSnapshot().activeId;
      if (saved) {
        a.setBody(id, "note: ");
        await run(600);
      }
      server.delayMs = 300;
      a.setBody(id, "note: first");
      await run(420); // the pause in the typing: this much is on its way
      a.setBody(id, "note: first and the rest");
      if (tells) a.flushOnHide();
      a.dispose();
      await run(gap);
      const notices: Notice[] = [];
      const b = make(server, st, notices);
      const started = b.start();
      await run(8000);
      await started;
      expect(bodies(b)).toEqual(["note: first and the rest"]);
      expect(server.texts()).toEqual(["note: first and the rest"]);
      expect(notices).toEqual([]);
      expect(b.getSnapshot().status).toBe("saved");
    }
  });
});

describe("8. one broken pad does not block the others", () => {
  it("a pad that always answers 500 leaves the other pads saving", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const bad = s.getSnapshot().activeId;
    s.setBody(bad, "bad");
    await run(600);
    server.broken.add(bad);
    s.setBody(bad, "bad again");
    const good = s.newPad("good pad text");
    await run(3000);
    expect(server.texts()).toContain("good pad text");
    expect(s.getSnapshot().status).not.toBe("saved");
    server.broken.clear();
    await run(15000);
    expect(server.pads.get(bad)!.body).toBe("bad again");
    expect(good).toBeTruthy();
  });

  it("the local-copy warning follows the pad that is waiting, not any past failure", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    st.full = true;
    s.setBody(s.getSnapshot().activeId, "no room");
    expect(s.getSnapshot().localOk).toBe(false);
    await run(1000);
    expect(s.getSnapshot().status).toBe("saved");
    expect(s.getSnapshot().localOk).toBe(true); // saved on the server: nothing depends on this browser
  });
});

describe("9. clean-up undo belongs to its pad", () => {
  it("undoes by pad id, after the tab changed", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const one = s.getSnapshot().activeId;
    s.setBody(one, "a  \nb  \n");
    s.setBody(one, "a\nb\n");
    const rec = s.recordEdit(one, 0, "a  \nb  \n", "a\nb\n");
    const two = s.newPad("other pad");
    s.select(two);
    expect(s.undoEdit(rec)).toBe(true);
    const snap = s.getSnapshot().pads;
    expect(snap.find((p) => p.id === one)!.body).toBe("a  \nb  \n");
    expect(snap.find((p) => p.id === two)!.body).toBe("other pad");
  });

  it("refuses when the text there is no longer what the tool made", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const one = s.getSnapshot().activeId;
    s.setBody(one, "ab");
    const rec = s.recordEdit(one, 0, "AB", "ab");
    s.setBody(one, "ab and then typed");
    expect(s.undoEdit(rec)).toBe(true); // the replaced part is still there: only that part goes back
    expect(s.getSnapshot().pads.find((p) => p.id === one)!.body).toBe("AB and then typed");
    s.setBody(one, "zz");
    expect(s.undoEdit(rec)).toBe(false);
  });
});

describe("A. ordinary typing in one window never makes a copy", () => {
  it("a refresh that overlaps saves (random delays, answers out of order) keeps one pad", async () => {
    const server = new FakeServer();
    server.jitter = true;
    const notices: Notice[] = [];
    const s = make(server, new MemStorage(), notices);
    await boot(s);
    const id = s.getSnapshot().activeId;
    for (let i = 0; i < 80; i++) {
      s.setBody(id, `text ${i}`);
      await run(390 + (i % 7) * 5); // the save is about to start, or just did
      void s.refresh();
      s.setBody(id, `text ${i} more`);
      await run(100 + (i % 11) * 20);
    }
    await run(3000);
    expect(notices).toEqual([]);
    expect(s.getSnapshot().pads).toHaveLength(1);
    expect(server.pads.get(id)!.body).toBe("text 79 more");
  });

  it("a list that is older than a save which finished meanwhile is not read as a restored backup", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "one");
    await run(600);
    const old = [...server.pads.values()].map((p) => ({ ...p })); // what a slow list would carry
    s.setBody(id, "two");
    await run(600); // saved: rev 2
    server.api.list = () => new Promise((res) => setTimeout(() => res(old), 10)); // answers with the old picture
    const p = s.refresh();
    await run(100);
    await p;
    await run(1000);
    expect(s.getSnapshot().pads).toHaveLength(1);
    expect(bodies(s)).toEqual(["two"]);
  });
});

describe("B. a full disk never removes the last good draft", () => {
  it("keeps the older record when the new one cannot be written", async () => {
    const server = new FakeServer();
    server.down = true;
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "good draft");
    st.full = true;
    s.setBody(id, "good draft and more that cannot be stored");
    expect(stored(st)).toContain("good draft");
    expect(s.atRisk).toBe(true);
  });
  it("makes room by dropping clean records first", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    const a = s.getSnapshot().activeId;
    s.setBody(a, "a".repeat(400));
    await run(600); // saved, so its record is only a copy
    const b = s.newPad();
    server.down = true;
    st.limit = 900;
    s.setBody(b, "b".repeat(300));
    s.setBody(b, "b".repeat(380));
    expect(stored(st)).toContain("b".repeat(380));
    expect(s.atRisk).toBe(false);
  });
});

describe("C. Delete forever holds", () => {
  const gone = async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "will be deleted forever");
    await run(600);
    const b = make(server, st);
    await boot(b);
    server.pads.delete(id); // "Delete forever" somewhere
    return { server, st, a, b, id };
  };
  it("a clean copy in another window is dropped, not put back", async () => {
    const { server, a, b, id, st } = await gone();
    await refresh(b);
    await run(1000);
    await refresh(a);
    await run(1000);
    expect(server.pads.has(id)).toBe(false);
    expect(stored(st)).not.toContain("will be deleted forever");
    expect(b.getSnapshot().pads.map((p) => p.id)).not.toContain(id);
  });
  it("the leftover record of a killed window is dropped too", async () => {
    const { server, a, id, st } = await gone();
    a.dispose();
    const c = make(server, st);
    await boot(c);
    await run(2000);
    expect(server.pads.has(id)).toBe(false);
    expect(stored(st)).not.toContain("will be deleted forever");
  });
  it("text typed since is still kept as a draft", async () => {
    const { b, id } = await gone();
    b.setBody(id, "will be deleted forever, and I kept typing");
    await refresh(b);
    await run(1500);
    expect(bodies(b)).toContain("will be deleted forever, and I kept typing");
  });
  it("after an older backup came back (epoch up) the pad is a draft again", async () => {
    const { server, b, id } = await gone();
    server.epochN++;
    await refresh(b);
    await run(1500);
    expect(server.pads.get(id)?.body).toBe("will be deleted forever");
  });
});

describe("D. an automatic archive is not undone", () => {
  it("compares stamps as moments, whatever the spelling", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const keep = s.getSnapshot().activeId;
    s.setBody(keep, "idle pad");
    s.newPad("another");
    await run(600);
    server.autoArchive(keep); // the server archives it after 30 days: nothing else changes
    await refresh(s);
    await run(1500);
    expect(server.pads.get(keep)!.archived_at).not.toBeNull(); // still archived
    expect(bodies(s)).toEqual(["another"]);
  });
});

describe("E. a third window takes over newer drafts", () => {
  it("follows the other window's typing while it has not edited the pad itself", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "base");
    await run(600);
    server.down = true;
    a.setBody(id, "draft one");
    const c = make(server, st); // opened during the outage
    await boot(c);
    a.setBody(id, "draft one and two");
    const key = [...st.data.keys()].find((k) => k.includes(`pad.${id}.`) && st.getItem(k)!.includes("and two"))!;
    c.onStorage(key, st.getItem(key));
    expect(c.getSnapshot().pads.find((p) => p.id === id)!.body).toBe("draft one and two");
    server.down = false;
    await run(8000);
    for (const w of [a, c]) await refresh(w);
    await run(3000);
    expect(server.pads.get(id)!.body).toBe("draft one and two");
    expect([...server.pads.values()].filter((p) => p.title.includes("other window"))).toEqual([]);
  });
});

describe("F. moving a tab of a pad deleted elsewhere", () => {
  it("does not bring its text back", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const one = s.getSnapshot().activeId;
    s.setBody(one, "first");
    const two = s.newPad("second");
    await run(600);
    server.pads.delete(one); // deleted forever in another window
    s.move(two, 0);
    await run(2000);
    s.move(one, 0);
    await run(2000);
    expect(server.pads.has(one)).toBe(false);
    expect(bodies(s)).not.toContain("first");
  });
});

describe("G. drafts that differ only by title are both kept", () => {
  it("merging compares the title too", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const rec = (title: string) => JSON.stringify({ id: "same1", title, body: "x", position: 1, rev: 0, baseBody: "", baseTitle: "", baseStamp: "", epoch: -1, serverPosition: null, state: "open", syncedState: "deleted", dirtyAt: 1 });
    st.setItem("ppos.scratch.pad.same1.w1", rec("title one"));
    st.setItem("ppos.scratch.pad.same1.w2", rec("title two"));
    const s = make(server, st);
    await boot(s);
    await run(1000);
    const titles = s.getSnapshot().pads.map((p) => p.title).join("|");
    expect(titles).toContain("title one");
    expect(titles).toContain("title two");
  });
});

describe("H. a pad closed here and opened again elsewhere", () => {
  it("comes back as a tab", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "shared");
    await run(600);
    s.newPad("second");
    await run(600);
    s.close(id);
    await run(600);
    expect(bodies(s)).toEqual(["second"]);
    const row = server.pads.get(id)!; // another window reopens it
    row.archived_at = null;
    row.rev += 1;
    row.updated_at = "2026-12-22T02:00:00.000000Z";
    await refresh(s);
    await run(100);
    expect(bodies(s)).toEqual(expect.arrayContaining(["shared", "second"]));
  });
});

describe("recheck: restore epochs and recovered drafts", () => {
  const savedPad = async () => {
    const server = new FakeServer();
    server.epochN = 5;
    const st = new MemStorage();
    const a = make(server, st);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "kept text");
    await run(600);
    return { server, st, a, id };
  };
  it("any different epoch is a restore, a lower one too", async () => {
    const { server, a, id } = await savedPad();
    server.pads.delete(id); // a restored older backup does not hold it
    server.epochN = 2; // (a data folder copied back by hand: the number went down)
    await refresh(a);
    await run(1500);
    expect(server.pads.get(id)?.body).toBe("kept text");
  });
  it("a pad reopened in another window is still open after a restart", async () => {
    const { server, st, a, id } = await savedPad();
    a.newPad("second");
    await run(600);
    a.close(id);
    await run(600);
    const row = server.pads.get(id)!;
    row.archived_at = null;
    row.rev += 1;
    row.updated_at = "2026-12-22T02:00:00.000000Z";
    await refresh(a);
    await run(100);
    a.dispose();
    const b = make(server, st);
    await boot(b);
    await run(600);
    expect(bodies(b)).toContain("kept text");
    expect(server.pads.get(id)!.archived_at).toBeNull();
  });
  it("a recovered draft (no epoch) takes the server's epoch once the server agrees, so Delete forever holds", async () => {
    const { server, st, a, id } = await savedPad();
    a.dispose();
    for (const [k, v] of [...st.data]) if (k.includes(`pad.${id}.`)) st.setItem(k, v.replace(/"epoch":\d+/, '"epoch":-1'));
    const b = make(server, st);
    await boot(b);
    await run(1500);
    await refresh(b);
    await run(500);
    server.pads.delete(id); // delete forever elsewhere
    await refresh(b);
    await run(1500);
    expect(server.pads.has(id)).toBe(false);
    expect(bodies(b)).not.toContain("kept text");
  });
});

describe("big pads", () => {
  it("the local copy of a big pad is written after a short pause, on blur and when the page is hidden", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    const id = s.getSnapshot().activeId;
    const wrote = () => stored(st).length;
    const before = wrote();
    s.setBody(id, "x".repeat(250_000));
    expect(wrote()).toBe(before); // not on every keystroke
    await vi.advanceTimersByTimeAsync(250);
    expect(wrote()).toBeGreaterThan(250_000);
    s.setBody(id, "y".repeat(250_000));
    s.flushLocal(); // blur
    expect(stored(st)).toContain("yyyy");
    s.setBody(id, "z".repeat(250_000));
    s.flushOnHide();
    expect(stored(st)).toContain("zzzz");
    expect(s.atRisk).toBe(false);
  });
  it("a small pad is still written at once", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    s.setBody(s.getSnapshot().activeId, "tiny");
    expect(stored(st)).toContain("tiny");
  });
});

describe("slow answers", () => {
  it("a slow list answer does not hide a pad made meanwhile", async () => {
    const server = new FakeServer();
    server.pads.set("srv", { id: "srv", title: "", body: "old", position: 1, created_at: "", updated_at: "2026-12-22T00:00:00.000000Z", archived_at: null, rev: 1 });
    const s = make(server);
    await boot(s);
    server.delayMs = 400;
    const p = s.refresh();
    const mine = s.newPad("made while the list was coming");
    await run(1500);
    await p;
    server.delayMs = 5;
    await run(1500);
    expect(s.getSnapshot().activeId).toBe(mine);
    expect(bodies(s)).toContain("made while the list was coming");
    expect(server.texts()).toContain("made while the list was coming");
  });
});

describe("steady typing is still stored", () => {
  const typeFor = async (s: ScratchStore, id: string, base: string, ms: number, check?: (t: number, typed: number) => void) => {
    for (let t = 100; t <= ms; t += 100) {
      s.setBody(id, base + "x".repeat(t / 100));
      await run(100); // faster than both pauses
      check?.(t, t / 100);
    }
  };
  it("a big pad reaches this browser within 1 s and the server within 5 s while the typing goes on", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    const id = s.getSnapshot().activeId;
    const base = "a".repeat(100_001);
    await typeFor(s, id, base, 11_000, (t) => {
      if (t === 1100 || t === 6000) expect(stored(st), `browser at ${t}`).toContain(base + "x");
      if (t === 5300) expect(server.pads.get(id)?.body.startsWith(base + "x"), "server at 5 s").toBe(true);
      if (t === 10_600) expect(server.pads.get(id)!.body.length, "server again").toBeGreaterThan(base.length + 50);
    });
  });
  it("a small pad reaches the server within 5 s too", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    await typeFor(s, id, "", 5300);
    expect(server.pads.get(id)?.body.startsWith("x")).toBe(true);
  });
});

describe("Undo last clean-up", () => {
  it("offers the last edit of a pad while its result is still there, one after the other", async () => {
    const s = make(new FakeServer());
    await boot(s);
    const id = s.getSnapshot().activeId;
    const apply = (start: number, before: string, after: string) => {
      s.setBody(id, s.getSnapshot().pads.find((p) => p.id === id)!.body.replace(before, after));
      s.recordEdit(id, start, before, after);
    };
    s.setBody(id, "b\na");
    expect(s.lastEdit(id)).toBeNull();
    apply(0, "b\na", "a\nb");
    apply(0, "a\nb", "A\nB");
    expect(s.lastEdit(id)?.untouched).toBe(true);
    expect(s.undoEdit(s.lastEdit(id)!.rec)).toBe(true);
    expect(bodies(s)).toEqual(["a\nb"]);
    expect(s.lastEdit(id)?.untouched).toBe(true); // the one before
    s.setBody(id, "a\nb typed on");
    expect(s.lastEdit(id)?.untouched).toBe(false); // Ctrl+Z is the browser's again
    expect(s.undoEdit(s.lastEdit(id)!.rec)).toBe(true); // the menu entry still finds the text
    expect(bodies(s)).toEqual(["b\na typed on"]);
  });
});

describe("Undo last clean-up never changes the wrong place", () => {
  const setup = async () => {
    const s = make(new FakeServer());
    await boot(s);
    const id = s.getSnapshot().activeId;
    const body = () => s.getSnapshot().pads.find((p) => p.id === id)!.body;
    const type = (next: string) => s.setBody(id, next);
    const clean = (start: number, len: number, to: (t: string) => string) => {
      const before = body().slice(start, start + len);
      const after = to(before);
      type(body().slice(0, start) + after + body().slice(start + len));
      s.recordEdit(id, start, before, after);
      return { before, after };
    };
    const menuUndo = () => {
      const last = s.lastEdit(id);
      return last ? s.undoEdit(last.rec) : false;
    };
    return { s, id, body, type, clean, menuUndo };
  };
  const upper = (t: string) => t.toUpperCase();

  it("a clean-up taken back with Ctrl+Z is forgotten: the same letters typed later are left alone", async () => {
    const { body, type, clean, menuUndo, s, id } = await setup();
    type("abc");
    clean(0, 3, upper);
    type("abc"); // the browser's own undo
    expect(s.lastEdit(id)).toBeNull();
    type("abc ABC song");
    expect(menuUndo()).toBe(false);
    expect(body()).toBe("abc ABC song");
  });

  it("after Ctrl+Z on a small clean-up, the big one before it is the last again", async () => {
    const { body, type, clean, menuUndo, s, id } = await setup();
    const rows = Array.from({ length: 3000 }, (_, i) => `row ${3000 - i}`).join("\n");
    type(rows);
    clean(0, rows.length, (t) => t.split("\n").reverse().join("\n"));
    const sorted = body();
    clean(0, 3, upper);
    type(sorted); // Ctrl+Z
    expect(s.lastEdit(id)?.untouched).toBe(true);
    expect(menuUndo()).toBe(true);
    expect(body()).toBe(rows);
  });

  it("typing over a word with one of equal length leaves Ctrl+Z to the browser", async () => {
    const { body, type, clean, s, id } = await setup();
    type("b\na\nword");
    clean(0, body().length, (t) => t.split("\n").sort().join("\n"));
    type(body().replace("word", "text"));
    expect(s.lastEdit(id)?.untouched).toBe(false);
  });

  it("follows the place through typing before it, and refuses when typed inside", async () => {
    const { body, type, clean, menuUndo } = await setup();
    type("one two");
    clean(4, 3, upper);
    type("zero one TWO");
    expect(menuUndo()).toBe(true);
    expect(body()).toBe("zero one two");
    clean(0, 4, upper);
    type("ZEXRO one two");
    expect(menuUndo()).toBe(false);
    expect(body()).toBe("ZEXRO one two");
  });

  it("property: an undo restores exactly the replaced part or changes nothing", async () => {
    // every character carries who wrote it, so "the right place" can be told from a look-alike
    for (let seed = 1; seed <= 300; seed++) {
      let x = seed * 2654435761;
      const rnd = (n: number) => {
        x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
        return Math.floor((x / 4294967296) * n);
      };
      const t = await setup();
      const native: string[] = []; // the browser's undo stack
      const made: { before: string; after: string }[] = [];
      const log: string[] = [];
      for (let step = 0; step < 40; step++) {
        const b = t.body();
        const what = rnd(10);
        if (what < 4) {
          const at = rnd(b.length + 1);
          const cut = rnd(3) === 0 ? rnd(Math.min(4, b.length - at) + 1) : 0;
          const ins = rnd(4) === 0 ? "" : ["a", "b", "A", " ", "\n"][rnd(5)]!.repeat(1 + rnd(2));
          const next = b.slice(0, at) + ins + b.slice(at + cut);
          if (next === b) continue;
          native.push(b);
          t.s.setBody(t.id, next, at + ins.length);
          log.push(`type ${JSON.stringify([at, cut, ins])}`);
        } else if (what < 6 && b.length) {
          const at = rnd(b.length);
          const len = 1 + rnd(b.length - at);
          const part = b.slice(at, at + len);
          const to = [upper(part), part.toLowerCase(), part.replace(/a/g, ""), [...part].reverse().join("")][rnd(4)]!;
          if (to === part) continue;
          native.push(b);
          made.push(t.clean(at, len, () => to));
          log.push(`clean ${JSON.stringify([at, part, to])}`);
        } else if (what < 8) {
          const prev = native.pop();
          if (prev === undefined) continue;
          t.type(prev);
          log.push("ctrl+z");
        } else {
          const last = t.s.lastEdit(t.id);
          if (!last) continue;
          const { before, after, untouched } = { before: last.rec.before, after: last.rec.after, untouched: last.untouched };
          const ok = t.s.undoEdit(last.rec);
          const now = t.body();
          log.push(`undo ${JSON.stringify([before, after, untouched, ok])}`);
          const restores = [...Array(b.length + 1).keys()].some((i) => b.startsWith(after, i) && now === b.slice(0, i) + before + b.slice(i + after.length));
          expect(ok ? restores : now === b, `seed ${seed}: ${log.join("; ")} :: ${JSON.stringify(b)} -> ${JSON.stringify(now)}`).toBe(true);
          if (ok) native.length = 0;
        }
      }
    }
  });
});

describe("a pad that gets a new id keeps its text box", () => {
  it("the key follows the typed text, and the undo records with it", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "one");
    await run(600);
    const key = s.getSnapshot().pads[0]!.key;
    server.pads.get(id)!.body = "from elsewhere";
    server.pads.get(id)!.rev = 2;
    s.setBody(id, "one two");
    await run(1500);
    const snap = s.getSnapshot();
    expect(snap.activeId).not.toBe(id);
    expect(snap.pads.find((p) => p.id === snap.activeId)!.key).toBe(key);
    expect(new Set(snap.pads.map((p) => p.key)).size).toBe(snap.pads.length);
  });
});

describe("typing in a pad that was moved to the trash elsewhere", () => {
  it("carries on in one new pad, and no reload makes another one", async () => {
    const server = new FakeServer();
    const st = new MemStorage();
    const s = make(server, st);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "first");
    await run(600);
    server.pads.get(id)!.deleted = true;
    s.setBody(id, "first and more");
    await run(1000);
    s.setBody(s.getSnapshot().activeId, "first and more, typed on");
    await run(1000);
    s.dispose();
    for (let i = 0; i < 3; i++) {
      const again = make(server, st);
      await boot(again);
      await run(3000);
      expect(bodies(again)).toEqual(["first and more, typed on"]);
      again.dispose();
    }
    expect([...server.pads.values()].filter((p) => !p.deleted && !p.archived_at)).toHaveLength(1);
  });
});
