import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ScratchApi, ScratchHttpError, type ServerPad } from "./scratchApi";
import { type Notice, ScratchStore, type StorageLike } from "./scratchStore";

class MemStorage implements StorageLike {
  data = new Map<string, string>();
  full = false;
  get length() {
    return this.data.size;
  }
  key(i: number) {
    return [...this.data.keys()][i] ?? null;
  }
  getItem(k: string) {
    return this.data.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    if (this.full) throw new Error("QuotaExceededError");
    this.data.set(k, v);
  }
  removeItem(k: string) {
    this.data.delete(k);
  }
}

/** A tiny server with the same rules as the real one: revisions, 409 with the current pad, idempotent create. */
class FakeServer {
  pads = new Map<string, ServerPad & { deleted?: boolean }>();
  down = false;
  log: string[] = [];
  inflight = 0;
  maxParallel = 0;
  private n = 0;
  private guard<T>(f: () => T): Promise<T> {
    this.inflight++;
    this.maxParallel = Math.max(this.maxParallel, this.inflight);
    return new Promise<T>((res, rej) =>
      setTimeout(() => {
        this.inflight--;
        if (this.down) return rej(new ScratchHttpError(undefined, "network"));
        try {
          res(f());
        } catch (e) {
          rej(e);
        }
      }, 5),
    );
  }
  private get(id: string) {
    const p = this.pads.get(id);
    if (!p || p.deleted) throw new ScratchHttpError(404, "gone");
    return p;
  }
  api: ScratchApi = {
    list: () => this.guard(() => [...this.pads.values()].filter((p) => !p.deleted && !p.archived_at).map((p) => ({ ...p }))),
    create: (pad) =>
      this.guard(() => {
        this.log.push(`create ${pad.id}`);
        const have = this.pads.get(pad.id);
        if (have?.deleted) throw new ScratchHttpError(409, "deleted");
        if (have) return { ...have };
        const p: ServerPad = { id: pad.id, title: pad.title, body: pad.body, position: pad.position ?? ++this.n, created_at: "", updated_at: "", archived_at: null, rev: 1 };
        this.pads.set(p.id, p);
        return { ...p };
      }),
    patch: (id, c) =>
      this.guard(() => {
        this.log.push(`patch ${id} ${JSON.stringify(c)}`);
        const p = this.get(id);
        if (c.expected_rev !== undefined && c.expected_rev !== p.rev) throw new ScratchHttpError(409, "changed", { ...p });
        if (c.body !== undefined && c.body !== p.body) (p.body = c.body), (p.rev += 1), (p.archived_at = null);
        if (c.title !== undefined && c.title !== p.title) (p.title = c.title), (p.rev += 1);
        if (c.position !== undefined) p.position = c.position;
        return { ...p };
      }),
    archive: (id) => this.guard(() => ((this.get(id).archived_at = "x"), this.get(id).rev++, { ...this.get(id) })),
    unarchive: (id) => this.guard(() => ((this.get(id).archived_at = null), this.get(id).rev++, { ...this.get(id) })),
    remove: (id) => this.guard(() => void (this.get(id).deleted = true)),
    restore: (id) =>
      this.guard(() => {
        const p = this.pads.get(id)!;
        p.deleted = false;
        p.rev++;
        return { ...p };
      }),
  };
}

let ids = 0;
function make(server: FakeServer, storage: MemStorage | null = new MemStorage(), notices?: Notice[]) {
  const store = new ScratchStore({ api: server.api, storage, newId: () => `id${++ids}`, backoffMs: [100, 200] });
  if (notices) store.onNotice((n) => notices.push(n));
  return store;
}
async function settle<T>(p: Promise<T>): Promise<T> {
  await vi.advanceTimersByTimeAsync(50);
  return p;
}
const boot = (s: ScratchStore) => settle(s.start());
const active = (s: ScratchStore) => s.getSnapshot().pads.find((p) => p.id === s.getSnapshot().activeId)!;

beforeEach(() => {
  vi.useFakeTimers();
  ids = 0;
});
afterEach(() => vi.useRealTimers());

describe("ScratchStore", () => {
  it("keeps what is typed in localStorage at once and on the server after a pause, one request at a time", async () => {
    const server = new FakeServer();
    const storage = new MemStorage();
    const s = make(server, storage);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "a");
    expect(JSON.parse(storage.getItem(`ppos.scratch.pad.${id}`)!).body).toBe("a"); // before any request
    expect(server.log).toEqual([]);
    s.setBody(id, "ab");
    s.setBody(id, "abc");
    expect(s.getSnapshot().status).toBe("saving");
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.body).toBe("abc");
    expect(server.log).toHaveLength(1); // the typing was one save
    expect(s.getSnapshot().status).toBe("saved");
    s.setBody(id, "abcd");
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.body).toBe("abcd");
    expect(server.maxParallel).toBe(1);
  });

  it("does not make a server pad for an empty tab", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    s.newPad();
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.pads.size).toBe(0);
    expect(s.getSnapshot().status).toBe("saved");
  });

  it("keeps the text while the server is down, says Offline, and saves when it is back", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "one");
    await vi.advanceTimersByTimeAsync(500);
    server.down = true;
    s.setBody(id, "one two");
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.getSnapshot().status).toBe("offline");
    expect(active(s).body).toBe("one two");
    s.setBody(id, "one two three");
    await vi.advanceTimersByTimeAsync(5000);
    expect(s.getSnapshot().status).toBe("offline");
    server.down = false;
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.getSnapshot().status).toBe("saved");
    expect(server.pads.get(id)!.body).toBe("one two three");
  });

  it("recovers unsaved text on the next load and sends it", async () => {
    const server = new FakeServer();
    const storage = new MemStorage();
    server.down = true;
    const a = make(server, storage);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "typed before the shutdown\n\ttabbed  ");
    await vi.advanceTimersByTimeAsync(300);
    server.down = false;
    const b = make(server, storage); // a new page load, same browser storage
    expect(active(b).body).toBe("typed before the shutdown\n\ttabbed  ");
    await boot(b);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.body).toBe("typed before the shutdown\n\ttabbed  ");
    expect(b.getSnapshot().status).toBe("saved");
  });

  it("a create whose answer was lost is retried with the same id and makes no second pad", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    const real = server.api.create;
    let first = true;
    server.api.create = async (p) => {
      const r = await real(p);
      if (first) {
        first = false;
        throw new ScratchHttpError(undefined, "lost answer");
      }
      return r;
    };
    s.setBody(id, "text");
    await vi.advanceTimersByTimeAsync(2000);
    expect(server.pads.size).toBe(1);
    expect(s.getSnapshot().status).toBe("saved");
  });

  it("still saves to the server when localStorage is full", async () => {
    const server = new FakeServer();
    const storage = new MemStorage();
    storage.full = true;
    const s = make(server, storage);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "no room here");
    expect(s.getSnapshot().localOk).toBe(false);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.body).toBe("no room here");
    const none = make(server, null);
    none.setBody(none.getSnapshot().activeId, "x");
    expect(none.getSnapshot().localOk).toBe(false);
  });

  it("two windows: the stale save keeps both texts in a new pad named (other window)", async () => {
    const server = new FakeServer();
    const notices: Notice[] = [];
    const a = make(server, new MemStorage());
    const b = make(server, new MemStorage(), notices);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "base");
    await vi.advanceTimersByTimeAsync(500);
    await boot(b);
    expect(active(b).body).toBe("base");
    server.down = true; // b types while it cannot reach the server
    b.setBody(id, "base + from b");
    await vi.advanceTimersByTimeAsync(600);
    expect(b.getSnapshot().status).toBe("offline");
    const saved = server.pads.get(id)!; // the other window saves first (the server is reachable for it)
    saved.body = "base + from a";
    saved.rev += 1;
    server.down = false;
    await vi.advanceTimersByTimeAsync(5000); // b's retry is refused: it was based on an older revision
    const snap = b.getSnapshot();
    expect(snap.pads).toHaveLength(2);
    const original = snap.pads.find((p) => p.id === id)!;
    const copy = snap.pads.find((p) => p.id !== id)!;
    expect(original.body).toBe("base + from a"); // what the server holds
    expect(copy.body).toBe("base + from b"); // nothing typed is lost
    expect(copy.title).toMatch(/\(other window\)$/);
    expect(snap.activeId).toBe(copy.id);
    expect(notices).toEqual([{ kind: "conflict", from: "base + from b", copyId: copy.id }]);
    expect(server.pads.get(id)!.body).toBe("base + from a");
    expect(server.pads.get(copy.id)!.body).toBe("base + from b");
  });

  it("a conflict where both sides ended with the same text just takes the new revision", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "same");
    await vi.advanceTimersByTimeAsync(500);
    server.pads.get(id)!.rev = 7; // another window saved the same words
    s.setBody(id, "same");
    s.setBody(id, "same!");
    server.pads.get(id)!.body = "same!";
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.getSnapshot().pads).toHaveLength(1);
    expect(s.getSnapshot().status).toBe("saved");
  });

  it("refreshes a pad nobody touched here, and shows pads made elsewhere", async () => {
    const server = new FakeServer();
    const a = make(server);
    const b = make(server);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "v1");
    await vi.advanceTimersByTimeAsync(500);
    await boot(b);
    a.setBody(id, "v2");
    const other = a.newPad("second pad");
    await vi.advanceTimersByTimeAsync(500);
    await settle(b.refresh());
    expect(b.getSnapshot().pads.map((p) => p.body).sort()).toEqual(["second pad", "v2"]);
    expect(other).toBeTruthy();
  });

  it("refresh never overwrites text typed here", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "v1");
    await vi.advanceTimersByTimeAsync(500);
    server.down = true;
    s.setBody(id, "v1 local");
    server.down = false;
    server.pads.get(id)!.body = "v1 elsewhere";
    server.pads.get(id)!.rev = 5;
    await settle(s.refresh());
    expect(active(s).body).toBe("v1 local");
  });

  it("closing a tab archives it, Undo opens it again; an empty one just goes", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "keep me");
    await vi.advanceTimersByTimeAsync(500);
    const empty = s.newPad();
    expect(s.close(empty)).toBe("dropped");
    expect(s.close(id)).toBe("archived");
    expect(s.getSnapshot().pads).toHaveLength(1); // a fresh empty pad takes its place
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.archived_at).toBeTruthy();
    expect(await settle(s.reopen(id))).toBe(true);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.archived_at).toBeNull();
    expect(s.getSnapshot().pads.some((p) => p.id === id && p.body === "keep me")).toBe(true);
  });

  it("a pad closed and re-opened before it was saved needs no server call", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "x");
    await vi.advanceTimersByTimeAsync(500);
    s.close(id);
    await settle(s.reopen(id));
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(id)!.archived_at).toBeNull();
  });

  it("reorders tabs and saves the new place", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const a = s.getSnapshot().activeId;
    s.setBody(a, "A");
    const b = s.newPad("B");
    const c = s.newPad("C");
    await vi.advanceTimersByTimeAsync(500);
    s.move(c, 0);
    expect(s.getSnapshot().pads.map((p) => p.body)).toEqual(["C", "A", "B"]);
    s.move(a, 2);
    expect(s.getSnapshot().pads.map((p) => p.body)).toEqual(["C", "B", "A"]);
    await vi.advanceTimersByTimeAsync(500);
    expect(server.pads.get(c)!.position).toBeLessThan(server.pads.get(b)!.position);
    expect(server.pads.get(b)!.position).toBeLessThan(server.pads.get(a)!.position);
  });

  it("remembers the active tab across loads", async () => {
    const server = new FakeServer();
    const storage = new MemStorage();
    const s = make(server, storage);
    await boot(s);
    s.setBody(s.getSnapshot().activeId, "one");
    const second = s.newPad("two");
    s.select(second);
    expect(make(server, storage).getSnapshot().activeId).toBe(second);
  });

  it("a text over the limit is kept here with a clear message and is not retried", async () => {
    const server = new FakeServer();
    const s = make(server);
    await boot(s);
    const id = s.getSnapshot().activeId;
    s.setBody(id, "x");
    await vi.advanceTimersByTimeAsync(500);
    server.api.patch = async () => {
      throw new ScratchHttpError(422, "This pad is too large to save (1.2 MB; the limit is 1 MB).");
    };
    s.setBody(id, "xx");
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.getSnapshot().status).toBe("error");
    expect(s.getSnapshot().message).toMatch(/too large/);
    expect(active(s).body).toBe("xx");
  });

  it("adopts a pad changed in another tab of the same browser, but not unsaved text", async () => {
    const server = new FakeServer();
    const storage = new MemStorage();
    const a = make(server, storage);
    await boot(a);
    const id = a.getSnapshot().activeId;
    a.setBody(id, "v1");
    await vi.advanceTimersByTimeAsync(500);
    const rec = JSON.parse(storage.getItem(`ppos.scratch.pad.${id}`)!);
    a.onStorage(`ppos.scratch.pad.${id}`, JSON.stringify({ ...rec, body: "v2", baseBody: null, rev: rec.rev + 1 }));
    expect(active(a).body).toBe("v2");
    a.onStorage(`ppos.scratch.pad.${id}`, JSON.stringify({ ...rec, body: "typing...", baseBody: "v1", rev: rec.rev + 2 }));
    expect(active(a).body).toBe("v2");
  });
});
