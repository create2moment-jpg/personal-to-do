import { allSavers, HEARTBEAT_MS, LEASE_MS, tabId } from "./noteSaver";

/** One note or Prompt Book page that has text waiting in this browser's outbox. */
export interface WaitingText {
  id: string;
  kind: "note" | "page";
  /** The title typed with the text, if any. */
  title?: string;
  /** The title the note or page had when the text was kept (names it after it has been purged). */
  label?: string;
  /** The text itself (what was typed and not stored). */
  body?: string;
  /** The storage keys that hold it (every tab's entry for this note or page). */
  keys: string[];
  /** Each entry on its own (a note typed in two tabs has two different texts): none is saved or removed without the others being looked at. */
  entries: { key: string; title?: string; body?: string }[];
  /** Changes when the waiting text does: a dismissal only holds for the text it was made for. */
  signature: string;
}

const hash = (text: string) => {
  let h = 5381;
  for (let i = 0; i < text.length; i++) h = ((h << 5) + h + text.charCodeAt(i)) | 0;
  return (h >>> 0).toString(36) + ":" + text.length;
};
const DISMISSED = "ppos.recovery-dismissed";
const readDismissed = (): Record<string, string> => {
  try {
    return JSON.parse(localStorage.getItem(DISMISSED) ?? "{}") as Record<string, string>;
  } catch {
    return {};
  }
};
/** Stop mentioning this waiting text (it stays where it is, and is still put back when the note or page is opened). */
export function dismissWaiting(w: Pick<WaitingText, "id" | "kind" | "signature">) {
  try {
    const all = readDismissed();
    all[`${w.kind}:${w.id}`] = w.signature;
    localStorage.setItem(DISMISSED, JSON.stringify(all));
  } catch {
    /* storage blocked: the notice may come back */
  }
}
/** Remove the waiting entries themselves (by key), once their text has been put somewhere else. */
export function discardWaiting(w: { keys: string[] }) {
  try {
    for (const k of w.keys) localStorage.removeItem(k);
  } catch {
    /* nothing to do */
  }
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
  const dismissed = readDismissed();
  try {
    for (let i = 0; i < ls.length; i++) {
      const key = ls.key(i) ?? "";
      if (!key.startsWith(OUTBOX)) continue;
      const rest = key.slice(OUTBOX.length);
      const dot = rest.lastIndexOf(".");
      const id = dot < 0 ? rest : rest.slice(0, dot);
      const owner = dot < 0 ? "legacy" : rest.slice(dot + 1);
      const beat = Number(ls.getItem(LIVE + owner) ?? 0);
      if (owner !== "legacy" && now - beat < Math.max(LEASE_MS, HEARTBEAT_MS * 2)) {
        // a live tab holds its text itself. This tab too, but only while a saver here is on it: what an earlier load of this
        // tab left (a reload while the page was deleted elsewhere) has no saver, and nobody else will mention it
        const mine = owner === tabId() && !allSavers().some((s) => s.noteId === id);
        if (!mine) continue;
      }
      let entry: { pending?: Record<string, unknown>; label?: unknown } | null = null;
      try {
        entry = JSON.parse(ls.getItem(key) ?? "null");
      } catch {
        continue;
      }
      const pending = (entry?.pending ?? {}) as { title?: string; body?: string };
      if (!Object.values(pending).some((v) => v !== undefined)) continue;
      const bare = id.startsWith("book:") ? id.slice(5) : id;
      const kind = id.startsWith("book:") ? "page" : "note";
      const prior = out.get(id);
      const raw = ls.getItem(key) ?? "";
      out.set(id, {
        id: bare,
        kind,
        title: pending.title ?? prior?.title,
        label: typeof entry?.label === "string" && entry.label.trim() ? entry.label : prior?.label,
        body: pending.body ?? prior?.body,
        keys: [...(prior?.keys ?? []), key],
        entries: [...(prior?.entries ?? []), { key, title: pending.title, body: pending.body }],
        signature: hash((prior?.signature ?? "") + raw),
      });
    }
  } catch {
    /* storage unreadable: nothing to say */
  }
  return [...out.values()].filter((w) => dismissed[`${w.kind}:${w.id}`] !== w.signature);
}
