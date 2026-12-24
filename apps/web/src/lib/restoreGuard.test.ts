// @vitest-environment jsdom
import { beforeEach, describe, expect, it, vi } from "vitest";

/** A page of its own: the modules keep what they saw for as long as the page lives. */
async function page() {
  vi.resetModules();
  const guard = await import("./restoreGuard");
  const { apiFetch } = await import("./bind");
  const { untilAnswered, UnclearError } = await import("./noteContent");
  const { api } = await import("./api");
  return { ...guard, apiFetch, untilAnswered, UnclearError, api };
}

let state = "3";
let sent: { path: string; mark: string | null }[] = [];
const refuses = (mark: string | null) => mark !== null && mark !== state;

beforeEach(() => {
  state = "3";
  sent = [];
  vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
    const mark = new Headers(init.headers).get("X-PPOS-Data");
    sent.push({ path: url, mark });
    if ((init.method ?? "GET") !== "GET" && refuses(mark)) return new Response(JSON.stringify({ detail: "x", error: "Restored" }), { status: 412, headers: { "X-PPOS-Restored": state } });
    return new Response("{}", { headers: { "X-PPOS-Data": state } });
  });
});

describe("a restore since this page was loaded", () => {
  it("a change names the state of the first answer, a read does not", async () => {
    const p = await page();
    await p.apiFetch("/api/tasks", { method: "POST" });
    await p.apiFetch("/api/tasks");
    await p.apiFetch("/api/tasks", { method: "PATCH" });
    expect(sent.map((s) => s.mark)).toEqual([null, null, "3"]);
    expect(p.isRestored()).toBe(false);
  });

  it("a refused change becomes the message about the restore, and those who listen hear it at once", async () => {
    const p = await page();
    const heard = vi.fn();
    p.subscribeRestored(heard);
    await p.apiFetch("/api/tasks");
    state = "4";
    await expect(p.api.boardChanges("b", [], [])).rejects.toThrow(p.RESTORED_MESSAGE);
    expect(p.isRestored()).toBe(true);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it("an answer read from other data tells it too, whichever of the two came first", async () => {
    const p = await page();
    await p.apiFetch("/api/tasks");
    state = "2";
    await p.apiFetch("/api/notes");
    expect(p.isRestored()).toBe(true);
    await expect(p.apiFetch("/api/notes", { method: "POST" })).rejects.toThrow(p.RESTORED_MESSAGE); // the mark stays that of the first
  });

  it("a step that is refused was surely not done; after a lost answer nobody knows", async () => {
    const p = await page();
    await p.apiFetch("/api/tasks");
    state = "4";
    const send = () => p.apiFetch("/api/notes/content/add", { method: "POST" });
    await expect(p.untilAnswered(send, () => {}, async () => {})).rejects.toThrow(p.RESTORED_MESSAGE);
    let first = true;
    const lostFirst = () => (first ? ((first = false), Promise.reject(new TypeError("no answer"))) : Promise.reject(new Error(p.RESTORED_MESSAGE)));
    const q = await page();
    await expect(q.untilAnswered(lostFirst, () => {}, async () => {})).rejects.toBeInstanceOf(q.UnclearError);
  });
});
