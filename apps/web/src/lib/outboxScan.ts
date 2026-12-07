import { HEARTBEAT_MS, LEASE_MS } from "./noteSaver";

/** One note or Prompt Book page that has text waiting in this browser's outbox. */
export interface WaitingText {
  id: string;
  kind: "note" | "page";
}

const OUTBOX = "ppos.note-outbox.";
const LIVE = "ppos.tab-live.";

/**
 * Notes and pages with text typed here that was never stored (the tab closed or crashed before it was saved). It is put
 * back when that note or page is opened; this finds them all at start-up so the person is told, instead of the text
 * waiting until (and unless) that one note is opened again. A tab that is still alive keeps its own text and is left out.
 */
export function waitingOutboxes(now = Date.now()): WaitingText[] {
  let ls: Storage;
  try {
    ls = localStorage;
  } catch {
    return [];
  }
  const out = new Map<string, WaitingText>();
  try {
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i) ?? "";
      if (!key.startsWith(OUTBOX)) continue;
      const rest = key.slice(OUTBOX.length);
      const dot = rest.lastIndexOf(".");
      const id = dot < 0 ? rest : rest.slice(0, dot);
      const owner = dot < 0 ? "legacy" : rest.slice(dot + 1);
      const beat = Number(ls.getItem(LIVE + owner) ?? 0);
      if (owner !== "legacy" && now - beat < Math.max(LEASE_MS, HEARTBEAT_MS * 2)) continue; // a live tab holds its text itself
      let entry: { pending?: Record<string, unknown> } | null = null;
      try {
        entry = JSON.parse(ls.getItem(key) ?? "null");
      } catch {
        continue;
      }
      const pending = entry?.pending ?? {};
      if (!Object.values(pending).some((v) => v !== undefined)) continue;
      const bare = id.startsWith("book:") ? id.slice(5) : id;
      out.set(id, { id: bare, kind: id.startsWith("book:") ? "page" : "note" });
    }
  } catch {
    /* storage unreadable: nothing to say */
  }
  return [...out.values()];
}
