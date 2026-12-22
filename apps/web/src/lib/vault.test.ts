import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { changesOf, type EntrySummary, isDirty, mergeFields, safeUrl, searchEntries, VaultError, VaultLocked, VaultStore } from "./vault";

const PASS = "made-up-words-for-this-test-only";
const entry = (id: string, part: Partial<EntrySummary> = {}): EntrySummary => ({
  id, kind: "login", revision: 1, created_at: "2026-12-01T10:00:00Z", updated_at: "2026-12-01T10:00:00Z", deleted_at: null,
  title: `Entry ${id}`, username: "sam", url: "", has_secret: true, has_notes: false, ...part,
}); // prettier-ignore
const OPEN = { state: "unlocked", this_window: true, seconds_left: 300, idle_minutes: 5, idle_choices: [5], revision: 1, weak: false, versions: [], sync: { state: "off", reason: null, message: null, kind: null, public: null, last_ok: null, both_changed: [], notice: null } };
const LOCKED = { ...OPEN, state: "locked", this_window: false, seconds_left: null, idle_minutes: null, revision: null };

type Answer = [number, unknown] | Promise<[number, unknown]>;
/** A store with a made-up server, clock and clipboard. */
function make(answers: Record<string, (body: Record<string, unknown>) => Answer> = {}) {
  const t = { now: 1_000_000, focus: true, clipboard: "before", clipFails: false, waits: [] as number[], said: [] as string[], calls: [] as { path: string; body: string; url: string; token: string | null }[] };
  const all: typeof answers = {
    "/unlock": () => [200, { session: "token-1", ...OPEN }],
    "/lock": () => [200, LOCKED],
    "/status": () => [200, OPEN],
    "/entries": () => [200, { entries: [entry("a"), entry("b")] }],
    "/entries/read": (b) => [200, { ...entry(String(b.id)), fields: [], old: [] }],
    "/entries/reveal": (b) => [200, { value: `v-${b.id}-${b.what}` }],
    ...answers,
  };
  const store = new VaultStore({
    now: () => t.now,
    wait: async (ms) => void t.waits.push(ms),
    announce: (w) => t.said.push(w),
    hasFocus: () => t.focus,
    writeClipboard: async (text) => {
      if (t.clipFails) throw new Error("not allowed");
      t.clipboard = text;
    },
    fetch: async (url, init) => {
      const path = url.replace("/api/secrets-vault", "");
      const body = String(init.body ?? "");
      t.calls.push({ path, body, url, token: new Headers(init.headers).get("X-PPOS-Vault") });
      const [status, data] = await all[path]!(body ? (JSON.parse(body) as Record<string, unknown>) : {});
      return new Response(JSON.stringify(data), { status });
    },
  });
  return { store, t };
}
async function opened(answers: Parameters<typeof make>[0] = {}) {
  const m = make(answers);
  await m.store.refreshStatus();
  await m.store.unlock(PASS);
  return m;
}
const gate = () => {
  let open!: (a: [number, unknown]) => void;
  return { answer: new Promise<[number, unknown]>((r) => (open = r)), open };
};

describe("safeUrl", () => {
  it("allows http and https only, and adds https when there is no scheme", () => {
    expect(safeUrl("https://example.com/a")).toBe("https://example.com/a");
    expect(safeUrl("example.com:8080/x")).toBe("https://example.com:8080/x");
    expect(safeUrl("http://127.0.0.1:3000")).toBe("http://127.0.0.1:3000/");
    for (const bad of ["javascript:alert(1)", "javascript://x/%0aalert(1)", "data:text/html,x", "file:///etc/passwd", "mailto:a@example.com", "https://user:pw@example.com", "", "two words"]) expect(safeUrl(bad), bad).toBeNull();
  });
});

describe("searchEntries", () => {
  const all = [entry("1", { title: "Zürich library", url: "https://lib.example" }), entry("2", { title: "Mail", url: "https://zurich.example", username: "findme" }), entry("3", { title: "Bank" })];
  it("looks in titles and addresses, not in user names, and puts titles first", () => {
    expect(searchEntries(all, "zurich").map((e) => e.id)).toEqual(["1", "2"]);
    expect(searchEntries(all, "findme")).toEqual([]);
    expect(searchEntries(all, "lib zür").map((e) => e.id)).toEqual(["1"]);
    expect(searchEntries(all, "").map((e) => e.id)).toEqual(["3", "2", "1"]);
  });
});

describe("locking", () => {
  it("blanks everything at once, before the server has answered, and tells the other windows only the word", async () => {
    const g = gate();
    const { store, t } = await opened({ "/lock": () => g.answer });
    store.select("a");
    await store.show("a", "secret");
    expect(store.get().shown?.value).toBe("v-a-secret");
    const p = store.lock();
    expect(store.get()).toMatchObject({ open: false, entries: null, selected: null, detail: null, shown: null });
    expect(t.said).toEqual(["locked"]);
    g.open([200, LOCKED]);
    await p;
    expect(store.get().status?.state).toBe("locked");
  });
  it("a 423 on any call blanks this window and tells the others", async () => {
    const { store, t } = await opened({ "/entries/reveal": () => [423, { error: "LockedError", detail: "locked" }] });
    store.select("a");
    await expect(store.show("a", "secret")).rejects.toBeInstanceOf(VaultLocked);
    expect(store.get().entries).toBeNull();
    expect(t.said).toEqual(["locked"]);
  });
  it("an answer that arrives after the lock is never shown", async () => {
    const g = gate();
    const { store } = await opened({ "/entries/reveal": () => g.answer });
    store.select("a");
    const p = store.show("a", "secret");
    store.lockHere(false);
    await store.unlock(PASS);
    store.select("a");
    g.open([200, { value: "too late" }]);
    await p;
    expect(store.get().shown).toBeNull();
  });
  it("copying that is overtaken by a lock puts nothing on the clipboard", async () => {
    const g = gate();
    const { store, t } = await opened({ "/entries/reveal": () => g.answer });
    const p = store.copy("a", "secret", "Password");
    store.lockHere(false);
    g.open([200, { value: "too late" }]);
    await expect(p).rejects.toBeInstanceOf(VaultLocked);
    expect(t.clipboard).toBe("before");
  });
  it("ends by the clock of this window, and `status` corrects it but does not extend it", async () => {
    const { store, t } = await opened({ "/status": () => [200, { ...OPEN, seconds_left: 100 }] });
    const before = t.now;
    t.now += 10_000;
    await store.refreshStatus();
    expect(store.get().deadline).toBe(before + 110_000);
    await store.loadEntries(); // real use starts the time again
    expect(store.get().deadline).toBe(t.now + 300_000);
    t.now += 299_000;
    store.tick();
    expect(store.get().open).toBe(true);
    t.now += 1_000;
    store.tick();
    expect(store.get()).toMatchObject({ open: false, entries: null });
  });
  it("a status that says locked blanks the window; the token is forgotten", async () => {
    const answers = { "/status": () => [200, OPEN] as [number, unknown] };
    const { store, t } = await opened({ "/status": () => answers["/status"]() });
    answers["/status"] = () => [200, LOCKED];
    await store.refreshStatus();
    expect(store.get()).toMatchObject({ open: false, entries: null });
    await store.refreshStatus();
    expect(t.calls.at(-1)!.token).toBeNull();
  });
});

describe("secrets stay in memory", () => {
  it("nothing sent to the vault is in the address", async () => {
    const { store, t } = await opened();
    store.select("a");
    await store.readSelected();
    await store.show("a", "secret");
    for (const c of t.calls) expect(c.url).toMatch(/^\/api\/secrets-vault\/[a-z/-]+$/);
  });
  it("the vault's files use no query cache, no browser storage (but one flag), no title and no raw HTML", () => {
    const read = (p: string) => readFileSync(new URL(p, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const files = ["./vault.ts", "../views/VaultView.tsx", "../components/vault/VaultEntry.tsx", "../components/vault/VaultGate.tsx", "../components/vault/VaultClip.tsx", "../components/vault/fields.tsx", "../components/vault/Generator.tsx", "../components/vault/VaultHistory.tsx", "../components/vault/VaultDeleted.tsx", "../components/vault/VaultSettings.tsx", "../components/vault/RecoverySheet.tsx", "../components/vault/VaultSync.tsx", "../components/vault/SyncHelp.tsx", "../components/vault/VaultStartFrom.tsx", "./vaultSync.ts"];
    const code = files.map(read).join("\n");
    expect(code).not.toMatch(/react-query|queryClient|sessionStorage|indexedDB|document\.title|dangerouslySetInnerHTML|innerHTML|caches\.|console\./);
    expect(code.match(/localStorage\.setItem\([^)]*\)/g)).toEqual(['localStorage.setItem(NOTE, "1")']);
  });
  it("only one value is shown at a time, and choosing another entry hides it", async () => {
    const { store } = await opened();
    store.select("a");
    await store.show("a", "secret");
    await store.show("a", "notes");
    expect(store.get().shown).toEqual({ id: "a", what: "notes", value: "v-a-notes" });
    store.select("b");
    expect(store.get().shown).toBeNull();
  });
});

describe("clipboard", () => {
  it("copies without showing, and clears after 30 seconds", async () => {
    const { store, t } = await opened();
    await store.copy("a", "secret", "Password");
    expect(t.clipboard).toBe("v-a-secret");
    expect(store.get().shown).toBeNull();
    expect(JSON.stringify(store.get())).not.toContain("v-a-secret");
    t.now += 29_000;
    store.tick();
    expect(t.clipboard).toBe("v-a-secret");
    t.now += 1_000;
    store.tick();
    await Promise.resolve();
    expect(t.clipboard).toBe("");
    expect(store.get().clip).toBeNull();
  });
  it("without focus it says so and clears when the focus is back; a refusal by the browser is the same", async () => {
    const { store, t } = await opened();
    await store.copy("a", "secret", "Password");
    t.now += 30_000;
    t.focus = false;
    store.tick();
    expect(store.get().clip?.state).toBe("pending");
    expect(t.clipboard).toBe("v-a-secret");
    t.focus = true;
    t.clipFails = true;
    await store.clearClipboard();
    expect(store.get().clip?.state).toBe("pending");
    t.clipFails = false;
    await store.clearClipboard();
    expect(t.clipboard).toBe("");
    expect(store.get().clip).toBeNull();
  });
  it("goes on after a lock, and leaves alone what was copied afterwards", async () => {
    const { store, t } = await opened();
    await store.copy("a", "secret", "Password");
    store.lockHere(false);
    expect(store.get().clip?.state).toBe("counting");
    store.clipReplaced(); // the person copied something else in this page
    t.clipboard = "something else";
    t.now += 60_000;
    store.tick();
    expect(t.clipboard).toBe("something else");
  });
});

describe("clearing what may be somebody else's", () => {
  it("says that it was cleared only when another program was in front since", async () => {
    const { store, t } = await opened();
    await store.copy("a", "secret", "Password");
    store.wentAway();
    t.now += 30_000;
    store.tick();
    await Promise.resolve();
    expect(store.get().clip).toMatchObject({ state: "cleared", label: "" });
    t.now += 10_000;
    store.tick();
    expect(store.get().clip).toBeNull();
  });
  it("Do not clear: nothing is written any more", async () => {
    const { store, t } = await opened();
    await store.copy("a", "secret", "Password");
    t.clipboard = "from another program";
    store.keepClipboard();
    t.now += 60_000;
    store.tick();
    expect(t.clipboard).toBe("from another program");
  });
});
it("after sleep a shown value goes at once, before the server is asked", async () => {
  const { store, t } = await opened();
  store.select("a");
  store.tick();
  await store.show("a", "secret");
  t.now += 1_000;
  expect(store.tick()).toBe(false);
  expect(store.get().shown).not.toBeNull();
  t.now += 60_000;
  expect(store.tick()).toBe(true);
  expect(store.get()).toMatchObject({ open: true, shown: null });
});

describe("saving", () => {
  const change = (store: VaultStore, title: string) => store.type("a", { title });
  async function editing(answers: Parameters<typeof make>[0] = {}) {
    const m = await opened(answers);
    m.store.select("a");
    await m.store.readSelected();
    m.store.startEdit();
    return m;
  }
  it("sends only what changed; a value that never arrived is never sent as blank", async () => {
    const { store, t } = await editing({ "/entries/update": (b) => [200, { ...entry("a", { title: String(b.title), revision: 2 }), fields: [], old: [] }] });
    change(store, "New name");
    expect(changesOf(store.get().drafts.a!)).toEqual({ title: "New name" });
    expect(await store.save("a")).toBe(true);
    expect(JSON.parse(t.calls.at(-1)!.body)).toEqual({ id: "a", base_revision: 1, title: "New name" });
    expect(store.get().drafts).toEqual({});
    expect(store.get().entries?.find((e) => e.id === "a")?.title).toBe("New name");
  });
  it("a slow save blocks nothing: reading, copying and locking go on", async () => {
    const g = gate();
    const { store, t } = await editing({ "/entries/update": () => g.answer });
    change(store, "Slow");
    const saving = store.save("a");
    expect(store.get().drafts.a?.state).toBe("saving");
    store.select("b");
    await store.copy("b", "secret", "Password");
    expect(t.clipboard).toBe("v-b-secret");
    await store.lock();
    expect(store.get().open).toBe(false);
    g.open([200, { ...entry("a", { title: "Slow", revision: 2 }), fields: [], old: [] }]);
    expect(await saving).toBe(true);
    expect(store.get()).toMatchObject({ open: false, entries: null, drafts: {} }); // saved, and still blank
  });
  it("a busy vault is waited for and asked again, not reported", async () => {
    let n = 0;
    const { store, t } = await editing({ "/entries/update": () => (++n < 3 ? [429, { error: "VaultBusyError", retry_after: 1 }] : [200, { ...entry("a", { revision: 2 }), fields: [], old: [] }]) });
    change(store, "Busy");
    expect(await store.save("a")).toBe(true);
    expect(t.waits).toEqual([1000, 1000]);
  });
  it("a failure keeps what was typed and can be tried again", async () => {
    let n = 0;
    const { store } = await editing({ "/entries/update": () => (++n === 1 ? [503, { error: "VaultFileError", detail: "the disk is full" }] : [200, { ...entry("a", { title: "Kept", revision: 2 }), fields: [], old: [] }]) });
    change(store, "Kept");
    expect(await store.save("a")).toBe(false);
    expect(store.get().drafts.a).toMatchObject({ state: "failed", error: "the disk is full", values: { title: "Kept" } });
    expect(await store.save("a")).toBe(true);
  });
  it("after a 409 both versions are there, and saving mine is based on the new one", async () => {
    let n = 0;
    const { store, t } = await editing({
      "/entries/update": () => (++n === 1 ? [409, { error: "VaultConflictError", revision: 4 }] : [200, { ...entry("a", { title: "Mine", revision: 5 }), fields: [], old: [] }]),
      "/entries/read": () => [200, { ...entry("a", n ? { title: "Theirs", username: "other", revision: 4 } : {}), fields: [], old: [] }],
    });
    change(store, "Mine");
    expect(await store.save("a")).toBe(false);
    expect(store.get().drafts.a).toMatchObject({ state: "conflict", values: { title: "Mine" }, theirs: { title: "Theirs", revision: 4 } });
    expect(await store.saveMine("a")).toBe(true);
    expect(JSON.parse(t.calls.at(-1)!.body)).toEqual({ id: "a", base_revision: 4, title: "Mine" }); // the other's user name stays
  });
  it("what was typed survives a lock and the next unlock, and is gone when the window closes", async () => {
    const { store } = await editing();
    change(store, "Half finished");
    store.lockHere(false);
    expect(store.get().open).toBe(false);
    await store.unlock(PASS);
    expect(store.get().drafts.a?.values.title).toBe("Half finished");
    store.close();
    expect(store.get().drafts).toEqual({});
  });
  it("a save that ends after lock and unlock never throws away what was typed since", async () => {
    const g = gate();
    const { store } = await editing({ "/entries/update": () => g.answer });
    change(store, "First");
    const p = store.save("a");
    store.lockHere(false);
    await store.unlock(PASS);
    change(store, "Second");
    g.open([200, { ...entry("a", { title: "First", revision: 2 }), fields: [], old: [] }]);
    await p;
    expect(store.get().drafts.a?.values.title).toBe("Second");
  });
  const field = (id: string, value: string | null, name = id) => ({ id, name, hidden: value === null, value });
  it("a field the other window added stays when mine is saved, and mine is on top", async () => {
    let n = 0;
    const { store, t } = await editing({
      "/entries/update": () => (++n === 1 ? [409, { error: "VaultConflictError", revision: 2 }] : [200, { ...entry("a", { revision: 3 }), fields: [], old: [] }]),
      "/entries/read": () => [200, { ...entry("a", { revision: n + 1 }), fields: n ? [field("pin", null), field("codes", null)] : [field("pin", null)], old: [] }],
    });
    store.type("a", { fields: [field("pin", null), field("mine", "typed")] });
    await store.save("a");
    expect(await store.saveMine("a")).toBe(true);
    expect((JSON.parse(t.calls.at(-1)!.body) as { fields: { id: string }[] }).fields.map((f) => f.id)).toEqual(["pin", "codes", "mine"]);
  });
  it("fields are merged one by one, and nothing typed is dropped", () => {
    const base = [field("a", "1"), field("b", "1"), field("c", null)];
    expect(mergeFields(base, [field("a", "mine"), field("c", null, "renamed")], [field("a", "1", "theirs"), field("b", "1"), field("c", null)])).toEqual([field("a", "mine", "theirs"), field("c", null, "renamed")]);
    expect(mergeFields(base, [field("a", "mine"), field("b", "1")], [field("c", null)])).toEqual([field("a", "mine")]); // removed there, but changed here
    expect(mergeFields(base, [field("a", "1"), field("c", null)], [field("a", "1"), field("b", "changed there"), field("c", null)])[1]).toEqual(field("b", "changed there"));
  });
  it("typed text for an entry that was deleted elsewhere stays selected and can be saved as a new entry", async () => {
    let gone = 0;
    const { store, t } = await editing({
      "/entries/read": () => (gone === 2 ? [404, { error: "NotFoundError", detail: "not there" }] : [200, { ...entry("a", { deleted_at: gone ? "2026-12-02T10:00:00Z" : null }), fields: [], old: [] }]),
      "/entries": () => [200, { entries: gone ? [entry("b")] : [entry("a"), entry("b")] }],
      "/entries/update": () => [404, { error: "NotFoundError", detail: "not there" }],
      "/entries/create": (b) => [200, { ...entry(String(b.id), { title: String(b.title) }), fields: [], old: [] }],
    });
    change(store, "Typed for hours");
    gone = 1;
    await store.readSelected();
    expect(store.get()).toMatchObject({ selected: "a", drafts: { a: { values: { title: "Typed for hours" } } } });
    gone = 2;
    await store.readSelected();
    expect(await store.save("a")).toBe(false);
    const id = store.get().selected!;
    expect(store.get().drafts[id]).toMatchObject({ isNew: true, state: "failed", values: { title: "Typed for hours" } });
    expect(await store.save(id)).toBe(true);
    expect(JSON.parse(t.calls.at(-1)!.body)).toMatchObject({ title: "Typed for hours", secret: "", notes: "" });
  });
  it("notes that were only fetched for editing are not kept over a lock; typed ones are", async () => {
    const { store } = await editing();
    await store.loadNotes("a");
    change(store, "Typed");
    store.lockHere(false);
    expect(JSON.stringify(store.get())).not.toContain("v-a-notes");
    expect(changesOf(store.get().drafts.a!)).toEqual({ title: "Typed" });
    store.type("a", { notes: "my own words" });
    store.lockHere(false);
    expect(store.get().drafts.a!.values.notes).toBe("my own words");
  });
  it("a form without anything typed is dropped", async () => {
    const { store } = await editing();
    expect(isDirty(store.get().drafts.a!)).toBe(false);
    store.select("b");
    expect(store.get().drafts).toEqual({});
  });
});

describe("the vault itself", () => {
  it("what another window saved is read at the next key or click, never by itself", async () => {
    let revision = 1;
    const { store, t } = await opened({ "/status": () => [200, { ...OPEN, revision }] });
    revision = 2;
    const n = t.calls.length;
    await store.refreshStatus();
    expect(t.calls.slice(n).map((c) => c.path)).toEqual(["/status"]);
    store.used();
    store.used();
    expect(t.calls.slice(n).map((c) => c.path)).toEqual(["/status", "/entries"]);
  });
  it("a new passphrase: open with the new session, and the other windows are told", async () => {
    const { store, t } = await opened({ "/passphrase": () => [200, { changed: true, session: "token-2", ...OPEN }] });
    await store.changePassphrase("old", "new");
    expect(store.get()).toMatchObject({ open: true, changed: "open" });
    expect(t.said).toEqual(["changed"]);
    await store.loadEntries();
    expect(t.calls.at(-1)!.token).toBe("token-2");
  });
  it("changed, but locked in the meantime: says so and is not reported as a failure", async () => {
    const { store } = await opened({ "/passphrase": () => [200, { changed: true, session: null, ...LOCKED }] });
    await store.changePassphrase("old", "new");
    expect(store.get()).toMatchObject({ open: false, entries: null, changed: "locked" });
    const g = gate();
    const m = await opened({ "/passphrase": () => g.answer });
    const p = m.store.changePassphrase("old", "new");
    await m.store.lock();
    g.open([200, { changed: true, session: "token-2", ...OPEN }]);
    await p;
    expect(m.store.get()).toMatchObject({ open: false, changed: "locked" });
  });
  it("an old value goes into the form and is sent only as that change", async () => {
    const { store } = await opened({ "/entries/read": () => [200, { ...entry("a", { revision: 3 }), fields: [], old: [{ revision: 1, replaced_at: "2026-12-01T10:00:00Z", replaced: [{ what: "field:f1", name: "PIN" }] }] }] });
    store.select("a");
    await store.readSelected();
    await store.useOld("a", "secret", 1);
    expect(changesOf(store.get().drafts.a!)).toEqual({ secret: "v-a-secret" });
    await store.useOld("a", "field:f1", 1);
    expect(store.get().drafts.a!.values.fields).toEqual([{ id: "f1", name: "PIN", hidden: true, value: "v-a-field:f1" }]);
  });
  it("a list that cannot be loaded says so and can be asked again", async () => {
    let n = 0;
    const { store } = await opened({ "/entries": () => (++n === 1 ? [503, { error: "VaultFileError", detail: "cannot be read" }] : [200, { entries: [] }]) });
    expect(store.get()).toMatchObject({ open: true, entries: null, problem: "cannot be read" });
    await store.loadEntries();
    expect(store.get()).toMatchObject({ entries: [], problem: "" });
  });
});

describe("opening", () => {
  it("passes on how long to wait and how much memory is needed", async () => {
    const { store } = make({ "/unlock": (b) => (b.open_anyway ? [200, { session: "x", ...OPEN }] : b.passphrase === "a" ? [429, { error: "TooManyAttemptsError", retry_after: 8 }] : [422, { error: "VaultCostlyError", needs_mb: 2048 }]) });
    await expect(store.unlock("a")).rejects.toMatchObject({ code: "TooManyAttemptsError", retryAfter: 8 });
    await expect(store.unlock("b")).rejects.toMatchObject({ code: "VaultCostlyError", needsMb: 2048 });
    await store.unlock("b", { open_anyway: true });
    expect(store.get().open).toBe(true);
  });
  it("a refusal (no paired browser) is a state of its own", async () => {
    const { store } = make({ "/status": () => [403, { error: "VaultNotAvailable", detail: "only in a paired browser" }] });
    await store.refreshStatus();
    expect(store.get().refused).toBe("only in a paired browser");
    expect(new VaultError(403, "", "x").status).toBe(403);
  });
});

describe("the sync with Git", () => {
  const ON = { ...OPEN.sync, state: "synced", kind: "ssh" };
  it("keeps the address nowhere, and says why the other place did not work", async () => {
    const { store } = await opened({ "/sync/test": () => [502, { error: "VaultSyncError", reason: "no_access", detail: "refused the login" }], "/sync/connect": () => [200, { ...OPEN, sync: ON }] });
    await expect(store.syncTest("git@host.example:me/made-up.git")).rejects.toMatchObject({ reason: "no_access", message: "refused the login" });
    await store.syncConnect("git@host.example:me/made-up.git");
    expect(store.get().status?.sync.state).toBe("synced");
    expect(JSON.stringify(store.get())).not.toContain("made-up.git");
  });
  it("another passphrase brings a new session: this window stays open with it, the others are told, and nobody is left guessing which one is valid", async () => {
    const { store, t } = await opened({ "/sync/open-theirs": () => [200, { session: "token-2", ...OPEN, revision: 5, sync: ON }] });
    await store.openTheirs("words-of-the-other-computer");
    expect(store.get()).toMatchObject({ open: true, changed: "theirs" });
    expect(t.said).toEqual(["changed"]);
    expect(t.calls.at(-1)).toMatchObject({ path: "/entries", token: "token-2" });
  });
  it("the same session back: nothing changed for the other windows", async () => {
    const { store, t } = await opened({ "/sync/open-theirs": () => [200, { session: "token-1", ...OPEN, sync: ON }] });
    await store.openTheirs("words-of-the-other-computer");
    expect(store.get()).toMatchObject({ open: true, changed: null });
    expect(t.said).toEqual([]);
  });
  it("a wrong one changes nothing and leaves the vault open", async () => {
    const { store } = await opened({ "/sync/open-theirs": () => [422, { error: "WrongPassphraseError", detail: "does not open it" }] });
    await expect(store.openTheirs("wrong")).rejects.toMatchObject({ status: 422 });
    expect(store.get()).toMatchObject({ open: true, changed: null });
    await store.refreshStatus(); // status is asked again afterwards
    expect(store.get().open).toBe(true);
  });
  it("locked while both are brought together: stays locked, and says that the other passphrase is valid now", async () => {
    const g = gate();
    const { store } = await opened({ "/sync/open-theirs": () => g.answer });
    const p = store.openTheirs("words-of-the-other-computer");
    store.lockHere(false);
    g.open([200, { session: "token-2", ...OPEN, sync: ON }]);
    await p;
    expect(store.get()).toMatchObject({ open: false, entries: null, changed: "theirs" });
  });
});

describe("the way back in", () => {
  const INFO = { state: "on", email: "sam@mail.example", email_hint: "s…@m…", made_at: null, questions: [], waiting: false };
  const A = ["one two three", "four five six", "seven eight nine"];
  it("a new passphrase in the same step: this window goes on with its new session, the others lock", async () => {
    const { store, t } = await opened({ "/recovery/confirm": () => [200, { ...INFO, passphrase_changed: true, session: "token-2", old_code_opens: "older" }] });
    const done = await store.recoveryConfirm("CODE", "a new one");
    expect(done).not.toHaveProperty("session");
    expect(store.get()).toMatchObject({ open: true, changed: "open" });
    expect(t.said).toEqual(["changed"]);
    expect(t.calls.at(-1)).toMatchObject({ path: "/status", token: "token-2" });
  });
  it("a code that arrives after the lock is never shown", async () => {
    const g = gate();
    const { store } = await opened({ "/recovery/begin": () => g.answer });
    const p = store.recoveryBegin(PASS, "sam@mail.example", []);
    store.lockHere(false);
    g.open([200, { ...INFO, code: "TOO-LATE" }]);
    await expect(p).rejects.toBeInstanceOf(VaultLocked);
  });
  it("a reset opens this window and gives the new code; locked meanwhile, it says that the passphrase is the new one", async () => {
    const answer = { reset: true, session: "token-9", code: "FRESH", ...OPEN };
    const a = make({ "/status": () => [200, LOCKED], "/recovery/reset": () => [200, answer] });
    await a.store.refreshStatus();
    expect(await a.store.recoveryReset("CODE", A, "a new one")).toBe("FRESH");
    expect(a.store.get()).toMatchObject({ open: true, changed: "open" });
    expect(JSON.stringify(a.store.get())).not.toMatch(/FRESH|seven eight|token-9/);
    const b = make({ "/status": () => [200, LOCKED], "/recovery/reset": () => [200, { ...answer, ...LOCKED, session: null, code: null }] });
    await b.store.refreshStatus();
    expect(await b.store.recoveryReset("CODE", A, "a new one")).toBeNull();
    expect(b.store.get()).toMatchObject({ open: false, changed: "locked" });
  });
  it("a wrong code or answer changes nothing and is not kept", async () => {
    const { store } = make({ "/status": () => [200, LOCKED], "/recovery/reset": () => [422, { error: "WrongRecoveryError", detail: "the code and the answers together do not open the vault" }] });
    await store.refreshStatus();
    await expect(store.recoveryReset("CODE", A, "a new one")).rejects.toMatchObject({ code: "WrongRecoveryError" });
    expect(store.get()).toMatchObject({ open: false, changed: null });
    expect(JSON.stringify(store.get())).not.toMatch(/CODE|seven/);
  });
  it("the copied code follows the 30 seconds of every value", async () => {
    const { store, t } = await opened();
    await store.copyShown("CODE", "Recovery code");
    expect(t.clipboard).toBe("CODE");
    t.now += 30_000;
    store.tick();
    await Promise.resolve();
    expect(t.clipboard).toBe("");
  });
});
