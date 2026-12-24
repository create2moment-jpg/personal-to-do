import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FieldSaver, type FieldStore } from "./fieldSaver";
import { planRecovery } from "./noteRecover";
import { NoteSaver } from "./noteSaver";

/** A server that knows its saves, as ppos.application.bases does. */
function server(text: string) {
  const saved = new Map<string, string>();
  const s = {
    text,
    send: async (v: string, base: string, _k: boolean, keys: { save_key: string; earlier_keys: string[] }) => {
      const refuse = (code: string) => Object.assign(new Error(code), { status: 409, code });
      if (saved.has(keys.save_key)) throw refuse("AlreadySavedError");
      const last = [...keys.earlier_keys].reverse().find((k) => saved.has(k));
      if (v !== s.text && (last ? saved.get(last) : base) !== s.text) throw refuse("ChangedElsewhereError");
      saved.set(keys.save_key, v);
      s.text = v;
    },
  };
  return s;
}

const stores = () => {
  const data = new Map<string, string>();
  return { data, getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v), removeItem: (k: string) => void data.delete(k) };
};

function page(srv: ReturnType<typeof server>, store: FieldStore | null, opts: { answerLost?: boolean; keepBoth?: boolean; limit?: number } = {}) {
  const asked: { theirs: string; mine: string; choose: { mine: () => void; theirs: () => void } }[] = [];
  const said: { kind: string; kept?: boolean }[] = [];
  const saver = new FieldSaver(
    {
      key: "k",
      store,
      send: async (...a) => {
        await srv.send(...a);
        if (opts.answerLost) throw new Error("Failed to fetch");
      },
      fetchServer: async () => srv.text,
      onValue: () => undefined,
      notify: (e) => said.push(e),
      keepBoth: opts.keepBoth,
      limit: opts.limit,
      ask: (theirs, mine, choose) => asked.push({ theirs, mine, choose }),
    },
    srv.text,
  );
  return { saver, asked, said };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("a copy whose save arrived, its answer lost with the page", () => {
  for (const later of ["A original", "B typed, and C"])
    it(`leaves “${later}” from another device alone, without a question`, async () => {
      const srv = server("A original");
      const store = stores();
      const first = page(srv, store, { answerLost: true, keepBoth: true });
      first.saver.change("B typed");
      await first.saver.flush(true);
      expect(srv.text).toBe("B typed");
      srv.text = later;
      const next = page(srv, store, { keepBoth: true });
      next.saver.recover(later);
      await vi.advanceTimersByTimeAsync(50);
      expect(srv.text).toBe(later);
      expect(next.saver.value).toBe(later);
      expect(next.asked).toEqual([]);
      expect(store.data.size).toBe(0);
    });

  it("with more typed since that never arrived: a one-line field asks", async () => {
    const srv = server("A");
    const store = stores();
    const first = page(srv, store, { answerLost: true });
    first.saver.change("B");
    await first.saver.flush(true);
    first.saver.change("B more");
    first.saver.close();
    srv.text = "A"; // put back elsewhere
    const next = page(srv, store);
    next.saver.recover("A");
    await vi.advanceTimersByTimeAsync(50);
    expect(srv.text).toBe("A");
    expect(next.asked[0]).toMatchObject({ theirs: "A", mine: "B more" });
    next.asked[0]!.choose.mine();
    await vi.advanceTimersByTimeAsync(50);
    expect(srv.text).toBe("B more");
  });

  it("with more typed since and nothing changed elsewhere: it is saved", async () => {
    const srv = server("A");
    const store = stores();
    const first = page(srv, store, { answerLost: true });
    first.saver.change("B");
    await first.saver.flush(true);
    first.saver.change("B more");
    first.saver.close();
    const next = page(srv, store);
    next.saver.recover("B");
    await vi.advanceTimersByTimeAsync(50);
    expect(srv.text).toBe("B more");
    expect(next.asked).toEqual([]);
  });

  it("the same in a page that stays open: a newer text elsewhere is shown, not overwritten", async () => {
    const srv = server("A");
    const opts = { answerLost: true };
    const p = page(srv, stores(), opts);
    p.saver.change("B");
    await p.saver.flush();
    srv.text = "A";
    opts.answerLost = false;
    await vi.advanceTimersByTimeAsync(5000);
    expect(srv.text).toBe("A");
    expect(p.saver.value).toBe("A");
    expect(p.saver.dirty).toBe(false);
  });

  it("from a version whose saves had no key: asked, also a long text, never sent by itself", async () => {
    const srv = server("A");
    const store = stores();
    store.setItem("k", JSON.stringify({ value: "B", base: "A", at: "", sent: ["B"] }));
    const p = page(srv, store, { keepBoth: true });
    p.saver.recover("A");
    await vi.advanceTimersByTimeAsync(50);
    expect(srv.text).toBe("A");
    expect(p.asked).toHaveLength(1);
    p.asked[0]!.choose.theirs();
    expect(p.saver.value).toBe("A");
    expect(store.data.size).toBe(0);
  });
});

it("asks when both texts together are longer than the server takes", async () => {
  const srv = server("theirs");
  const p = page(srv, stores(), { keepBoth: true, limit: 100 });
  p.saver.base = "old";
  p.saver.change("mine ".repeat(10));
  await p.saver.flush();
  expect(p.asked).toHaveLength(1);
  expect(srv.text).toBe("theirs");
});

it("says when the browser keeps no copy, and that closing would lose the text", async () => {
  const full: FieldStore = { ...stores(), setItem: () => { throw new Error("QuotaExceededError"); } };
  for (const store of [full, null]) {
    const srv = server("A");
    srv.send = async () => { throw new Error("Failed to fetch"); };
    const p = page(srv, store);
    expect(p.saver.atRisk).toBe(false);
    p.saver.change("B");
    expect(p.saver.atRisk).toBe(true);
    await p.saver.flush();
    expect(p.said).toEqual([expect.objectContaining({ kind: "error", kept: false })]);
    p.saver.discard();
    expect(p.saver.atRisk).toBe(false);
  }
});

describe("a note's kept text", () => {
  const entry = { pending: { body: "B" }, known: "A", sending: undefined, rev: 3, at: 0 };
  it("is typed back when the note is as it was, also after another change of its title", () => {
    for (const rev of [3, 4]) expect(planRecovery(entry, { body: "A", title: "T", rev }, false).kind).toBe("queue");
  });
  it("becomes a note of its own when it had arrived and the old text was put back since", () => {
    expect(planRecovery(entry, { body: "A", title: "T", rev: 5 }, false)).toEqual({ kind: "copy", body: "B" });
  });
  const note = (title: string, rev: number, more = {}) => ({ body: "A", title, kind: "general", tags: ["x"], rev, ...more });
  const typed = { pending: { title: "Mine" }, was: { title: "Old" }, known: "A", rev: 3, at: 0 };
  it("never writes a title over one set since", () => {
    expect(planRecovery(typed, note("Old", 3), false)).toEqual({ kind: "queue", changes: { title: "Mine" } });
    expect(planRecovery(typed, note("Old", 4), false)).toEqual({ kind: "queue", changes: { title: "Mine" } }); // only its text changed
    expect(planRecovery(typed, note("Mine", 4), false)).toEqual({ kind: "drop" }); // it had arrived
    expect(planRecovery(typed, note("Theirs", 5), false)).toEqual({ kind: "drop", ask: { title: "Mine" } });
    expect(planRecovery(typed, note("Theirs", 4), false)).toEqual({ kind: "drop", ask: { title: "Mine" } });
    expect(planRecovery(typed, note("Old", 5), false)).toEqual({ kind: "drop", ask: { title: "Mine" } }); // it may have been put back
    const { was: _was, ...older } = typed; // kept by an earlier version of the app
    expect(planRecovery(older, note("Old", 4), false)).toEqual({ kind: "drop", ask: { title: "Mine" } });
  });
  it("asks about kind, tags and a rating too, and only about those that changed", () => {
    const e = { ...typed, pending: { title: "Mine", kind: "meeting", tags: ["y"], rating: 4 }, was: { title: "Old", kind: "general", tags: ["x"], rating: null } };
    expect(planRecovery(e, note("Theirs", 4), false)).toEqual({ kind: "queue", changes: { kind: "meeting", tags: ["y"], rating: 4 }, ask: { title: "Mine" } });
    expect(planRecovery(e, note("Mine", 5, { tags: ["z"], kind: "meeting", rating: 4 }), false)).toEqual({ kind: "drop", ask: { tags: ["y"] } });
  });
  it("with a text: the text is saved or kept, the title is asked about", () => {
    const e = { ...typed, pending: { title: "Mine", body: "B" } };
    expect(planRecovery(e, note("Old", 3), false)).toEqual({ kind: "queue", changes: { title: "Mine", body: "B" } });
    expect(planRecovery(e, note("Theirs", 4), false)).toEqual({ kind: "queue", changes: { body: "B" }, ask: { title: "Mine" } });
    expect(planRecovery(e, note("Theirs", 5, { body: "B" }), false)).toEqual({ kind: "drop", ask: { title: "Mine" } });
    expect(planRecovery(e, note("Theirs", 5, { body: "C" }), false)).toEqual({ kind: "copy", body: "B", ask: { title: "Mine" } });
  });
  it("the saver says what a title was typed over, only for the revision it writes on", () => {
    const saver = new NoteSaver<{ rev: number }>("n-was", { send: () => new Promise(() => undefined), onSaved: () => undefined });
    saver.setRev({ rev: 3, body: "A" });
    saver.hold({ rev: 3, title: "Old", kind: "general", tags: ["x"] });
    saver.queue({ title: "Mine" });
    expect(saver.outboxEntry()).toMatchObject({ pending: { title: "Mine" }, was: { title: "Old" }, rev: 3 });
    saver.hold({ rev: 4, title: "Theirs" });
    expect(saver.outboxEntry().was).toBeUndefined();
    saver.discard();
  });
});
