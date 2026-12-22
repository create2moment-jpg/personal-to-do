import { afterEach, describe, expect, it, vi } from "vitest";
import { api, PURGE_CHUNK } from "./api";

describe("Empty trash with many boards", () => {
  afterEach(() => vi.unstubAllGlobals());
  it("is sent in requests the server accepts and the answers are joined", async () => {
    const sizes: number[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_u: string, init: RequestInit) => {
        const boards = JSON.parse(String(init.body)).boards as { id: string }[];
        sizes.push(boards.length);
        return new Response(JSON.stringify({ purged: boards.map((b) => b.id), skipped: [] }), { status: 200, headers: { "Content-Type": "application/json" } });
      }),
    );
    const all = Array.from({ length: PURGE_CHUNK * 2 + 7 }, (_, n) => ({ id: `b${n}`, deleted_at: "2026-12-22T00:00:00Z" }));
    const r = await api.purgeDeletedBoards(all);
    expect(sizes).toEqual([PURGE_CHUNK, PURGE_CHUNK, 7]);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(1000);
    expect(r.purged).toHaveLength(all.length);
  });
});
