import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../lib/api";
import { discardWaiting, dismissWaiting, waitingOutboxes, type WaitingText } from "../lib/outboxScan";
import { useUi } from "../lib/ui-store";

type Where = "here" | "trashed" | "gone" | "unknown";
interface Item extends WaitingText {
  label: string;
  where: Where;
  busy?: boolean;
}

const what = (w: { kind: "note" | "page" }) => (w.kind === "page" ? "Prompt Book page" : "note");

/** Find what each waiting text belongs to: its title, and whether the note is still there, in the trash, or gone. */
async function resolve(w: WaitingText, trashed: Map<string, string> | null): Promise<Item> {
  const fallback = w.title?.trim() || (w.kind === "note" ? trashed?.get(w.id)?.trim() : "") || (w.kind === "page" ? "an untitled page" : "an untitled note");
  try {
    const found = w.kind === "page" ? await api.node(w.id) : await api.note(w.id);
    return { ...w, label: found.title?.trim() || fallback, where: "here" };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { ...w, label: fallback, where: w.kind === "note" && trashed?.has(w.id) ? "trashed" : "gone" };
    return { ...w, label: fallback, where: "unknown" }; // offline or busy: it opens like any other
  }
}

/**
 * At start-up: unsaved text from an earlier session is waiting in some notes or pages. Name them, open each one, and
 * for a note that is in the trash (or gone) offer to restore it or keep the text as a new note; any item can be dismissed.
 */
export function RecoveryNotice() {
  const ui = useUi();
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const waiting = waitingOutboxes();
      if (!waiting.length) return;
      let trashed: Map<string, string> | null = null;
      try {
        trashed = new Map((await api.deletedNotes()).map((n) => [n.id, n.title] as const));
      } catch {
        /* offline: the notes are treated as present */
      }
      const resolved = await Promise.all(waiting.map((w) => resolve(w, trashed)));
      if (live) setItems(resolved);
    }, 1200); // after the app has opened the note it was on (that one recovers by itself)
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, []);

  if (!items.length) return null;
  const drop = (w: Item) => setItems((all) => all.filter((x) => x !== w));
  const busy = (w: Item, on: boolean) => setItems((all) => all.map((x) => (x === w ? { ...x, busy: on } : x)));
  const open = (w: Item) => {
    ui.navigate(w.kind === "page" ? "book" : "notes", w.id);
    drop(w); // it is put back and saved when it opens
  };
  const restore = async (w: Item) => {
    busy(w, true);
    try {
      await api.restoreDeletedNote(w.id);
      open(w);
    } catch (e) {
      busy(w, false);
      toast.error(`Couldn’t restore “${w.label}”`, { description: e instanceof Error ? e.message : undefined });
    }
  };
  const keepAsNew = async (w: Item) => {
    busy(w, true);
    try {
      const made = await api.createNote({ title: `${w.title?.trim() || w.label} (recovered)`, body: w.body ?? "" });
      discardWaiting(w); // only now that the text is stored somewhere
      drop(w);
      toast.success("Saved as a new note", { description: made.title });
      ui.navigate("notes", made.id);
    } catch (e) {
      busy(w, false);
      toast.error("Couldn’t save the text as a note", { description: e instanceof Error ? e.message : "It is still kept here." });
    }
  };
  const dismiss = (w: Item) => {
    dismissWaiting(w);
    drop(w);
  };
  return (
    <section className="recovery-notice" role="region" aria-label="Unsaved text from an earlier session">
      <h3>
        Unsaved text from an earlier session is waiting in {items.length} {items.length === 1 ? "place" : "places"}
      </h3>
      <p className="faint">It is put back when you open the {items.every((i) => i.kind === "page") ? "page" : "note or page"}.</p>
      <ul>
        {items.map((w) => (
          <li key={`${w.kind}:${w.id}`}>
            <span className="recovery-what">
              <strong>{w.label}</strong> <span className="faint">({what(w)}{w.where === "trashed" ? ", in the trash" : w.where === "gone" ? ", no longer exists" : ""})</span>
            </span>
            <span className="recovery-actions">
              {w.where === "trashed" && (
                <button type="button" className="btn" disabled={w.busy} onClick={() => void restore(w)}>
                  Restore from trash
                </button>
              )}
              {(w.where === "trashed" || w.where === "gone") && w.kind === "note" ? (
                <button type="button" className="btn" disabled={w.busy} onClick={() => void keepAsNew(w)}>
                  Save as a new note
                </button>
              ) : (
                <button type="button" className="btn" disabled={w.busy || w.where === "gone"} onClick={() => open(w)}>
                  Open {what(w)}
                </button>
              )}
              <button type="button" className="btn" disabled={w.busy} onClick={() => dismiss(w)} aria-label={`Dismiss the notice about ${w.label}`}>
                Dismiss
              </button>
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
