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

export interface ScratchApi {
  list(): Promise<ServerPad[]>;
  create(pad: { id: string; title: string; body: string; position?: number }, keepalive?: boolean): Promise<ServerPad>;
  patch(id: string, changes: { title?: string; body?: string; position?: number; expected_rev?: number }, keepalive?: boolean): Promise<ServerPad>;
  archive(id: string): Promise<ServerPad>;
  unarchive(id: string): Promise<ServerPad>;
  remove(id: string): Promise<void>;
  restore(id: string): Promise<ServerPad>;
}

async function call<T>(method: string, path: string, body?: unknown, keepalive = false): Promise<T> {
  if (method !== "GET" && isRestored()) throw new ScratchHttpError(undefined, RESTORED_MESSAGE);
  let res: Response;
  try {
    res = await apiFetch(path, {
      method,
      headers: body === undefined ? undefined : { "Content-Type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
      keepalive,
    });
  } catch (e) {
    throw new ScratchHttpError(undefined, e instanceof Error ? e.message : "network error"); // no status: the server could not be reached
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
  archive: (id) => call("POST", `/api/scratch/${encodeURIComponent(id)}/archive`),
  unarchive: (id) => call("POST", `/api/scratch/${encodeURIComponent(id)}/unarchive`),
  remove: (id) => call("DELETE", `/api/scratch/${encodeURIComponent(id)}`),
  restore: (id) => call("POST", `/api/scratch/${encodeURIComponent(id)}/restore`),
};

export const archivedPads = (q: string) => call<PadSummary[]>("GET", `/api/scratch?state=archived&q=${encodeURIComponent(q)}`);
export const getPad = (id: string) => call<ServerPad>("GET", `/api/scratch/${encodeURIComponent(id)}`);

export interface TrashedPad {
  id: string;
  title: string;
  preview: string;
  deleted_at: string | null;
}
export const trashedPads = () => call<TrashedPad[]>("GET", "/api/scratch/trash");
export const deleteForever = (id: string) => call<void>("DELETE", `/api/scratch/trash/${encodeURIComponent(id)}`);
export const emptyTrash = () => call<{ removed: number }>("DELETE", "/api/scratch/trash");
