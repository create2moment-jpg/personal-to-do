import { apiFetch } from "./bind";
import { friendlyMessage } from "./errors";
import { RESTORED_MESSAGE, isRestored } from "./restoreGuard";

/** A pad as the server sends it. */
export interface ServerPad {
  id: string;
  title: string;
  body: string;
  position: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  rev: number;
}

/** A pad in the Archive list: a preview instead of the whole text. */
export interface PadSummary {
  id: string;
  title: string;
  preview: string;
  size: number;
  created_at: string;
  updated_at: string;
  archived_at: string | null;
  rev: number;
}

const TIMEOUT_MS = 20_000;

export class ScratchHttpError extends Error {
  constructor(
    readonly status: number | undefined,
    message: string,
    /** A 409: the pad as it is on the server now. */
    readonly current?: ServerPad,
  ) {
    super(message);
  }
}

/** The version of the pad the caller's copy is based on: the revision, and its stamp (told apart even after a restore). */
export interface Expect {
  expected_rev?: number;
  expected_stamp?: string;
}

/** Where a pad is on the server, and which version of it. */
export interface PadWhere {
  state: "open" | "archived" | "deleted" | "missing";
  rev: number;
  updated_at: string | null;
}

export interface ScratchApi {
  list(): Promise<ServerPad[]>;
  create(pad: { id: string; title: string; body: string; position?: number }, keepalive?: boolean): Promise<ServerPad>;
  patch(id: string, changes: { title?: string; body?: string; position?: number; expected_rev?: number; expected_stamp?: string }, keepalive?: boolean): Promise<ServerPad>;
  archive(id: string, expect?: Expect): Promise<ServerPad>;
  unarchive(id: string, expect?: Expect): Promise<ServerPad>;
  /** What became of a pad this window holds: still open, archived, deleted, or not on the server at all. */
  state(id: string): Promise<PadWhere>;
  remove(id: string): Promise<void>;
  restore(id: string): Promise<ServerPad>;
  /** Counts the restores of an older backup the server went through (a pad's records from before one are suspect). */
  epoch(): Promise<number>;
}

async function call<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  if (method !== "GET" && isRestored()) throw new ScratchHttpError(undefined, RESTORED_MESSAGE);
  let res: Response;
  const ctl = new AbortController();
  const timer = keepalive ? undefined : setTimeout(() => ctl.abort(), TIMEOUT_MS); // a request that never answers must not block the others
  try {
    res = await apiFetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
      signal: ctl.signal,
    });
  } catch (e) {
    throw new ScratchHttpError(undefined, e instanceof Error ? e.message : "network error"); // no status: the server could not be reached
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    let message = res.statusText;
    let current: ServerPad | undefined;
    try {
      const data = (await res.json()) as { detail?: unknown; current?: ServerPad };
      if (typeof data.detail === "string") message = data.detail;
      current = data.current;
    } catch {
      /* not JSON */
    }
    throw new ScratchHttpError(res.status, friendlyMessage(message), current);
  }
  return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
}

export const scratchApi: ScratchApi = {
  list: () => call("GET", "/api/scratch?state=open"),
  create: (pad, keepalive) => call("POST", "/api/scratch", pad, keepalive),
  patch: (id, changes, keepalive) => call("PATCH", `/api/scratch/${encodeURIComponent(id)}`, changes, keepalive),
  archive: (id, expect) => call("POST", `/api/scratch/${encodeURIComponent(id)}/archive`, expect ?? {}),
  unarchive: (id, expect) => call("POST", `/api/scratch/${encodeURIComponent(id)}/unarchive`, expect ?? {}),
  state: (id) => call<PadWhere>("GET", `/api/scratch/${encodeURIComponent(id)}/state`),
  remove: (id) => call("DELETE", `/api/scratch/${encodeURIComponent(id)}`),
  restore: (id) => call("POST", `/api/scratch/${encodeURIComponent(id)}/restore`),
  epoch: async () => (await call<{ restore_epoch?: number }>("GET", "/api/health")).restore_epoch ?? 0,
};

/** A page of closed pads; the words are searched in the body of a POST, so they never reach an access log. */
/** Where the next page starts: after the last row already shown. */
export interface Cursor {
  at: string;
  id: string;
}
export const archivedPads = (q: string, after?: Cursor, limit = 100) =>
  call<{ items: PadSummary[]; total: number }>("POST", "/api/scratch/archive/query", { q, limit, after_at: after?.at, after_id: after?.id });
export const getPad = (id: string) => call<ServerPad>("GET", `/api/scratch/${encodeURIComponent(id)}`);

export interface TrashedPad {
  id: string;
  title: string;
  preview: string;
  deleted_at: string | null;
}
/** `snapshot` and `total` are what "Empty" names, so the server removes exactly what was shown. */
export const trashedPads = (after?: Cursor, limit = 50) =>
  call<{ items: TrashedPad[]; total: number; snapshot: string }>("GET", `/api/scratch/trash?limit=${limit}${after ? `&after_at=${encodeURIComponent(after.at)}&after_id=${encodeURIComponent(after.id)}` : ""}`);
export const deleteForever = (id: string, deletedAt: string | null) =>
  call<void>("DELETE", `/api/scratch/trash/${encodeURIComponent(id)}${deletedAt ? `?deleted_at=${encodeURIComponent(deletedAt)}` : ""}`);
export const emptyTrash = (until: string, expect: number) =>
  call<{ removed: number; skipped: number }>("DELETE", `/api/scratch/trash?until=${encodeURIComponent(until)}&expect=${expect}`);
