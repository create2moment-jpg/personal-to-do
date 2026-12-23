import { type QueryClient, useQuery, useQueryClient } from "@tanstack/react-query";
import { Archive, ArrowRight, FolderInput, Lock, Sparkles, Undo2 } from "lucide-react";
import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { errorText } from "../../lib/errors";
import { type HomeId, homesApi, type PlacedNote, type Placement } from "../../lib/noteHomes";
import { type TidyItem, tidyApi, type TidySuggestion } from "../../lib/noteTidy";
import { tryUndo } from "../../lib/tryUndo";
import { cx } from "../../lib/util";
import { MoveDialog } from "../notes/MoveDialog";
import { refreshHomes, sayInbox } from "../notes/moves";
import { Dialog } from "../primitives";
import "../../styles/tidy.css";

/** What was done to one note, so that "Undo all" can take it back. */
interface Done {
  id: string;
  kind: "moved" | "archived" | "left";
  before: PlacedNote[];
  added: string[];
}

const placeOf = (s: TidySuggestion): Placement | null => (s.home ? { home: s.home as HomeId, project_id: s.project_id, area_id: s.area_id } : null);

async function takeBack(qc: QueryClient, done: Done[]) {
  try {
    const before = done.flatMap((d) => d.before);
    if (before.length) sayInbox((await homesApi.move(before, true)).inbox.length);
    for (const d of done.filter((x) => x.added.length)) {
      const note = await api.note(d.id); // only the tags added here are taken off again
      await api.updateNote(d.id, { tags: note.tags.filter((t) => !d.added.includes(t)) });
      void qc.invalidateQueries({ queryKey: ["note", d.id] });
    }
    toast.success("Undone: everything is as before");
  } finally {
    refreshHomes(qc);
  }
}

/** One sitting: the list is taken when it starts, so notes do not shift under the keys. */
export default function TidySheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const qc = useQueryClient();
  const { data, isError } = useQuery({ queryKey: ["note-tidy"], queryFn: tidyApi.queue, staleTime: Infinity, gcTime: 0 });
  const [at, setAt] = useState(0);
  const [done, setDone] = useState<Done[]>([]);
  const [choosing, setChoosing] = useState(false);
  const [busy, setBusy] = useState(false);
  const item: TidyItem | undefined = data?.items[at];

  // for closing while the last move is on its way: it counts too
  const doneNow = useRef<Done[]>([]);
  const moving = useRef<Promise<void>>(Promise.resolve());

  const act = (kind: Done["kind"], to: Placement | null, tags: string[]) => (moving.current = move(kind, to, tags));
  const move = async (kind: Done["kind"], to: Placement | null, tags: string[]) => {
    if (!item || busy) return;
    setBusy(true);
    const entry: Done = { id: item.id, kind, before: [], added: [] };
    try {
      if (tags.length) {
        const note = await api.note(item.id);
        entry.added = tags.filter((t) => !note.tags.includes(t));
        if (entry.added.length) await api.updateNote(item.id, { tags: [...note.tags, ...entry.added] });
      }
      if (to) entry.before = (await homesApi.move([{ id: item.id, ...to }])).before;
      setDone((doneNow.current = [...doneNow.current, entry]));
      setAt((i) => i + 1);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
      refreshHomes(qc);
      void qc.invalidateQueries({ queryKey: ["note", item.id] });
    }
  };

  const undoAll = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await takeBack(qc, done);
      setDone((doneNow.current = []));
      setAt(0);
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      setBusy(false);
    }
  };
  /** Closed by Escape, a click beside it or the button: "Undo all" goes with the sheet, so it is offered once more. */
  const close = async () => {
    onClose();
    await moving.current;
    const left = doneNow.current;
    const n = left.filter((d) => d.before.length || d.added.length).length;
    if (n) toast.success(`Tidied ${n} ${n === 1 ? "note" : "notes"}`, { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(() => takeBack(qc, left)) } });
  };

  const count = (k: Done["kind"]) => done.filter((d) => d.kind === k).length;
  return (
    <>
      <Dialog open={open && !choosing} onClose={() => void close()} label="Tidy the Inbox" width={620}>
        <div className="tidy">
          <header className="tidy-head">
            <h3>Tidy the Inbox</h3>
            <span className="faint" aria-live="polite">
              {item ? `${at + 1} of ${data!.items.length}` : ""}
            </span>
          </header>
          {!data ? (
            <p className="faint">{isError ? "Can’t read the Inbox. Close this and try again." : "Looking through the Inbox…"}</p>
          ) : item ? (
            <Card key={item.id} item={item} model={data.model} busy={busy} onAct={act} onOther={() => setChoosing(true)} chosen={choosing} />
          ) : (
            <div className="tidy-done" role="status">
              <p>{data.total === 0 ? "The Inbox is empty. Nothing to tidy." : "That is all for now."}</p>
              {done.length > 0 && (
                <p className="faint">
                  Moved {count("moved")}, archived {count("archived")}, left {count("left")}.
                </p>
              )}
              {data.total > data.items.length && <p className="faint">{data.total - data.items.length} more wait for another time.</p>}
              <button type="button" className="btn primary" autoFocus onClick={() => void close()}>
                Close
              </button>
            </div>
          )}
          <footer className="tidy-foot">
            <span className="faint">Nothing is deleted.</span>
            {done.length > 0 && (
              <button type="button" className="btn sm ghost" disabled={busy} onClick={() => void undoAll()}>
                <Undo2 /> Undo all ({done.length})
              </button>
            )}
          </footer>
        </div>
      </Dialog>
      <MoveDialog
        open={open && choosing}
        title="Move to"
        onClose={() => setChoosing(false)}
        onPick={(d) => void act(d.to.home === "archive" ? "archived" : "moved", d.to, pressed.current)}
      />
    </>
  );
}

/** The tags pressed on the note in view: "Other place…" leaves the card and still applies them. */
const pressed: { current: string[] } = { current: [] };

function Card({ item, model, busy, onAct, onOther, chosen }: { item: TidyItem; model: boolean; busy: boolean; onAct: (kind: Done["kind"], to: Placement | null, tags: string[]) => Promise<void>; onOther: () => void; chosen: boolean }) {
  // the model's answer is shown beside the rules' suggestion and never replaces it: nothing moves under a key press
  const { data: guess } = useQuery({ queryKey: ["note-tidy", "model", item.id], queryFn: () => tidyApi.askModel(item.id), enabled: model && !item.locked, staleTime: Infinity, retry: false });
  const rules = item.suggestion;
  const to = placeOf(rules);
  const other = guess && guess.home && !(guess.home === rules.home && guess.project_id === rules.project_id && guess.area_id === rules.area_id) ? guess : null;
  const offered = [...new Set([...rules.tags, ...(guess?.tags ?? [])])].slice(0, 5);
  const [tags, setTags] = useState<string[]>(() => pressed.current.filter((t) => rules.tags.includes(t) && chosen));
  pressed.current = tags;
  const first = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (busy) return;
    // after the dialog has taken the focus; and after a save that failed: its button was off meanwhile, and lost the focus
    const t = setTimeout(() => !(document.activeElement !== card.current && card.current?.contains(document.activeElement)) && first.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [busy]);
  const toggle = (t: string) => setTags((l) => (l.includes(t) ? l.filter((x) => x !== t) : [...l, t]));
  const move = (s: TidySuggestion) => void onAct("moved", placeOf(s), tags);
  const leave = () => void onAct("left", null, tags);
  const archive = () => void onAct("archived", { home: "archive" }, []);
  const onKey = (e: KeyboardEvent) => {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const k = e.key.toLowerCase();
    const tag = offered[Number(k) - 1];
    const run = k === "m" && other ? () => move(other) : k === "o" ? onOther : k === "l" || k === "arrowright" ? leave : k === "a" ? archive : tag ? () => toggle(tag) : null;
    if (!run) return;
    e.preventDefault();
    run();
  };
  return (
    <div ref={card} className="tidy-card" onKeyDown={onKey}>
      <article className="tidy-note" aria-label={`Note: ${item.title}`}>
        <h4>
          {item.locked && <Lock aria-label="Locked" />} {item.title}
        </h4>
        <p className="faint">{item.locked ? "Locked: only the title is used." : item.snippet || "No text yet."}</p>
      </article>
      <div className="tidy-suggestion" aria-live="polite">
        {to ? (
          <>
            <p>
              Suggested: <strong>{rules.label}</strong>
            </p>
            <p className="faint">Because {rules.why.join("; ")}.</p>
          </>
        ) : (
          <p className="faint">No suggestion for this one: choose a place, or leave it.</p>
        )}
        {other && (
          <button type="button" className="btn sm" disabled={busy} onClick={() => move(other)} aria-keyshortcuts="m">
            <Sparkles /> Your local model suggests {other.label} <kbd className="kbd">M</kbd>
          </button>
        )}
      </div>
      {offered.length > 0 && (
        <div className="tidy-tags" role="group" aria-label="Tags to add">
          <span className="faint">Add tags:</span>
          {offered.map((t, i) => (
            <button key={t} type="button" className={cx("btn sm", tags.includes(t) && "primary")} aria-pressed={tags.includes(t)} aria-keyshortcuts={String(i + 1)} onClick={() => toggle(t)}>
              #{t}
            </button>
          ))}
        </div>
      )}
      <div className="tidy-actions">
        {to && (
          <button ref={first} type="button" className="btn primary" disabled={busy} onClick={() => move(rules)} aria-keyshortcuts="Enter">
            <ArrowRight /> Move <kbd className="kbd">↵</kbd>
          </button>
        )}
        <button ref={to ? undefined : first} type="button" className="btn" disabled={busy} onClick={onOther} aria-keyshortcuts="o">
          <FolderInput /> Other place… <kbd className="kbd">O</kbd>
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={leave} aria-keyshortcuts="l">
          Leave it <kbd className="kbd">L</kbd>
        </button>
        <button type="button" className="btn ghost" disabled={busy} onClick={archive} aria-keyshortcuts="a">
          <Archive /> Archive <kbd className="kbd">A</kbd>
        </button>
      </div>
    </div>
  );
}
