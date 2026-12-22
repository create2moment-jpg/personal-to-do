import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../lib/api";
import { watchReadable } from "../lib/boardReadable";
import { createNoteCopy, discardSeen, firstLines, keptEntries } from "../lib/lockedCopy";
import { OUTBOX_DONE_EVENT, setSecretNote } from "../lib/noteSaver";
import { discardWaiting, dismissWaiting, waitingOutboxes, type WaitingText } from "../lib/outboxScan";
import { copyKey, requestRecovery } from "../lib/recoveryCopy";
import { useUi } from "../lib/ui-store";

type Where = "here" | "trashed" | "gone" | "unknown";
interface Item extends WaitingText {
  label: string;
  where: Where;
  busy?: boolean;
  /** For a page that is in the trash or gone: the book it was in (a copy of its text goes there). */
  bookId?: string;
  /** A page that is in the trash inside a deleted chapter or section: which one (restoring the page brings it back too). */
  inside?: string;
}

const what = (w: { kind: "note" | "page" }) => (w.kind === "page" ? "Prompt Book page" : "note");

/** Find what each waiting text belongs to: its title, and whether the note is still there, in the trash, or gone. */
async function resolve(w: WaitingText, trashed: Map<string, string> | null, trashedPages: Map<string, { title: string; book_id: string }> | null): Promise<Item> {
  const page = w.kind === "page" ? trashedPages?.get(w.id) : undefined;
  const fallback = w.title?.trim() || w.label?.trim() || (w.kind === "note" ? trashed?.get(w.id)?.trim() : page?.title.trim()) || (w.kind === "page" ? "an untitled page" : "an untitled note");
  try {
    if (w.kind === "page") {
      // asked the quiet way (it always answers 200): a page deleted with its chapter is "in the trash", not "no longer exists"
      const found = await api.nodeState(w.id);
      if (found.state === "live") return { ...w, label: found.title?.trim() || fallback, where: "here" };
      const label = w.title?.trim() || w.label?.trim() || found.title?.trim() || fallback;
      if (found.state === "trashed") return { ...w, label, bookId: found.book_id, where: "trashed", inside: found.root_id && found.root_id !== w.id ? `${found.root_kind ?? "chapter"} “${found.root_title ?? ""}”` : undefined };
      return { ...w, label, bookId: page?.book_id, where: "gone" };
    }
    const found = await api.note(w.id);
    if (found.locked) setSecretNote(w.id, true); // remembered, should the note be deleted for good
    return { ...w, label: found.title?.trim() || fallback, where: "here" };
  } catch (e) {
    if (e instanceof ApiError && e.status === 404) return { ...w, label: fallback, bookId: page?.book_id, where: (w.kind === "note" ? trashed?.has(w.id) : !!page) ? "trashed" : "gone" };
    return { ...w, label: fallback, where: "unknown" }; // offline or busy: it opens like any other
  }
}

const sameKey = (a: { kind: string; id: string }, b: { kind: string; id: string }) => a.kind === b.kind && a.id === b.id;

/**
 * At start-up: unsaved text from an earlier session is waiting in some notes or pages. Name them, open each one, and
 * for a note that is in the trash (or gone) offer to restore it or keep the text as a new note; any item can be dismissed.
 */
export function RecoveryNotice() {
  const ui = useUi();
  const qc = useQueryClient();
  const [items, setItems] = useState<Item[]>([]);
  useEffect(() => watchReadable((id) => ui.navigate("boards", id)), []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    let live = true;
    const t = setTimeout(async () => {
      const waiting = waitingOutboxes();
      if (!waiting.length) return;
      let trashed: Map<string, string> | null = null;
      let trashedPages: Map<string, { title: string; book_id: string }> | null = null;
      try {
        const ids = waiting.filter((w) => w.kind === "note").map((w) => w.id);
        trashed = new Map((ids.length ? (await api.deletedNotes({ ids })).items : []).map((n) => (n.locked && setSecretNote(n.id, true), [n.id, n.title] as const)));
      } catch {
        /* offline: the notes are treated as present */
      }
      try {
        const ids = waiting.filter((w) => w.kind === "page").map((w) => w.id);
        trashedPages = new Map((ids.length ? (await api.deletedNodes({ ids })).items : []).map((n) => [n.id, { title: n.title, book_id: n.book_id }] as const));
      } catch {
        /* offline: the pages are treated as present */
      }
      const resolved = await Promise.all(waiting.map((w) => resolve(w, trashed, trashedPages)));
      if (live) setItems(resolved);
    }, 1200); // after the app has opened the note it was on (that one recovers by itself)
    return () => {
      live = false;
      clearTimeout(t);
    };
  }, []);

  useEffect(() => {
    // the text of a row was put back, saved or copied (the note or page opened and dealt with it): the row is stale
    const on = (e: Event) => {
      const id = (e as CustomEvent<{ id?: string }>).detail?.id;
      setItems((all) =>
        all.filter((w) => {
          if ((w.kind === "page" ? `book:${w.id}` : w.id) !== id) return true;
          try {
            return w.entries.some((en) => localStorage.getItem(en.key) !== null); // another tab's entry is still waiting
          } catch {
            return true;
          }
        }),
      );
    };
    window.addEventListener(OUTBOX_DONE_EVENT, on);
    return () => window.removeEventListener(OUTBOX_DONE_EVENT, on);
  }, []);

  if (!items.length) return null;
  // rows are matched by what they are (a note or page), not by object: a row that is busy is a new object each time
  const drop = (w: Item) => setItems((all) => all.filter((x) => !sameKey(x, w)));
  const busy = (w: Item, on: boolean) => setItems((all) => all.map((x) => (sameKey(x, w) ? { ...x, busy: on } : x)));
  const open = (w: Item) => {
    ui.navigate(w.kind === "page" ? "book" : "notes", w.id);
    // it is put back and saved when it opens; when it is already open (or its copy failed before) it looks again now
    requestRecovery(w.kind === "page" ? `book:${w.id}` : w.id);
    drop(w);
  };
  const restore = async (w: Item) => {
    busy(w, true);
    try {
      if (w.kind === "page") {
        await api.restoreDeletedNode(w.id);
        void qc.invalidateQueries({ queryKey: ["book-trash"] });
        void qc.invalidateQueries({ queryKey: ["book-tree"] });
      }
      else await api.restoreDeletedNote(w.id);
      open(w);
    } catch (e) {
      busy(w, false);
      toast.error(`Couldn’t restore “${w.label}”`, { description: e instanceof Error ? e.message : undefined });
    }
  };
  /** Every different text is saved (one entry per tab: two tabs typed two texts); an entry is only removed once its text is stored. */
  const keepAsNew = async (w: Item) => {
    busy(w, true);
    const bodies = [...new Set(w.entries.map((e) => e.body).filter((b): b is string => b !== undefined))];
    let made: { id: string; title: string } | undefined;
    try {
      let bookId = w.bookId;
      if (w.kind === "page" && !bookId) bookId = (await api.books())[0]?.id;
      if (w.kind === "page" && !bookId) throw new Error("There is no Prompt Book to put it in.");
      for (const body of bodies) {
        const title = w.title?.trim() || w.label;
        const client_key = copyKey(`recovered:${w.kind}:${w.id}`, title, body); // a retry whose answer was lost is not stored twice
        made =
          w.kind === "page"
            ? await api.createNode({ book_id: bookId!, kind: "page", title, copy_label: "recovered", body, client_key })
            : await createNoteCopy(w.id, { title, copy_label: "recovered", body, client_key }, { ask: true });
        discardWaiting({ keys: w.entries.filter((e) => e.body === body).map((e) => e.key) }); // only now that this text is stored
      }
      discardWaiting({ keys: w.entries.filter((e) => e.body === undefined).map((e) => e.key) }); // a title only
      drop(w);
      toast.success(bodies.length > 1 ? `Saved as ${bodies.length} new ${what(w)}s` : `Saved as a new ${what(w)}`, { description: made?.title });
      if (made) ui.navigate(w.kind === "page" ? "book" : "notes", made.id);
    } catch (e) {
      // what was stored is gone from the list; what was not stays, with its entries
      const left = w.entries.filter((en) => localStorage.getItem(en.key) !== null);
      setItems((all) => all.map((x) => (sameKey(x, w) ? { ...x, busy: false, entries: left, keys: left.map((l) => l.key) } : x)));
      toast.error(`Couldn’t save the text as a ${what(w)}`, { description: e instanceof Error ? e.message : "It is still kept here." });
    }
  };
  const dismiss = (w: Item) => {
    dismissWaiting(w);
    drop(w);
    // hiding the notice does not remove the text: say so, and offer to
    const kept = keptEntries(w.keys);
    const holds = firstLines(kept);
    toast("Hidden, but the text stays readable in this browser", {
      description: holds ? `It holds ${holds}` : undefined,
      duration: 15_000,
      action: { label: "Discard", onClick: () => discardSeen(kept) },
    });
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
              <strong>{w.label}</strong> <span className="faint">({what(w)}{w.where === "trashed" ? (w.inside ? `, in the trash with its ${w.inside}` : ", in the trash") : w.where === "gone" ? ", no longer exists" : ""})</span>
            </span>
            <span className="recovery-actions">
              {w.where === "trashed" && (
                <button type="button" className="btn" disabled={w.busy} onClick={() => void restore(w)}>
                  Restore from trash
                </button>
              )}
              {w.where === "trashed" || w.where === "gone" ? (
                <button type="button" className="btn" disabled={w.busy} onClick={() => void keepAsNew(w)}>
                  Save as a new {what(w)}
                </button>
              ) : (
                <button type="button" className="btn" disabled={w.busy} onClick={() => open(w)}>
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
