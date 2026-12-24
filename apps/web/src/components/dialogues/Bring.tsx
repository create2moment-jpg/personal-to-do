/**
 * "What I bring" (B-180): the lines the owner chose, in their order, each with what it changed, what was learned and
 * what comes next; below, what to ask and what to agree on. What is typed here saves itself and leaves a field only
 * when the owner deletes it. While the page of the occasion is locked, all of it is only shown.
 */
import { closestCenter, DndContext, type DragEndEvent, KeyboardSensor, PointerSensor, useSensor, useSensors } from "@dnd-kit/core";
import { arrayMove, SortableContext, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { CSS } from "@dnd-kit/utilities";
import { useQueryClient } from "@tanstack/react-query";
import { GripVertical, Lock, Plus, Sparkles, Trash2 } from "lucide-react";
import { Fragment, type MutableRefObject, useEffect, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { DialogueItemOut, DialogueOut } from "../../lib/api.gen";
import { errorText } from "../../lib/errors";
import { heldLine, holdLine, dropLine, leftLines } from "../../lib/keptFields";
import { ensureUnlocked } from "../../lib/lock";
import { randomId } from "../../lib/noteSaver";
import { tryUndo } from "../../lib/tryUndo";
import { useKeptField } from "../../lib/useKeptField";
import { Allowed, Answering, Asking, type DialogueSuggest, Missing, QuestionsFor, ShorterFor, useDialogueSuggest } from "./Suggestions";

/** Sends what a field holds now; true when the server has it. */
export type Flushes = MutableRefObject<Set<() => Promise<boolean>>>;

export const flushAll = async (flushes: Flushes) => (await Promise.all([...flushes.current].map((f) => f()))).every(Boolean);

const ITEM_FIELDS = [
  ["changed", "What it changed"],
  ["learned", "What I learned"],
  ["next", "What I want next"],
] as const;
const FROM: Record<DialogueItemOut["kind"], string> = { task: "task", evidence: "evidence", skill: "skill", goal: "goal", document: "document", note: "note", review: "from your review", own: "your own line" };

function Field({ dialogue, name, item = "", label, server, flushes, rows = 1, hideLabel }: { dialogue: DialogueOut; name: string; item?: string; label: string; server: string; flushes: Flushes; rows?: number; hideLabel?: boolean }) {
  const locked = dialogue.note.state === "locked";
  if (locked)
    return server ? (
      <div className="dlg-field">
        {!hideLabel && <span>{label}</span>}
        <p className="dlg-read">{server}</p>
      </div>
    ) : null;
  return <Editable key={`${name}:${item}`} dialogue={dialogue} name={name} item={item} label={label} server={server} flushes={flushes} rows={rows} hideLabel={hideLabel} />;
}

function Editable({ dialogue, name, item, label, server, flushes, rows, hideLabel }: { dialogue: DialogueOut; name: string; item: string; label: string; server: string; flushes: Flushes; rows: number; hideLabel?: boolean }) {
  // encrypted on the server: then none of it is kept in this browser either
  const f = useKeptField("dialogue.field", `${dialogue.id}:${name}:${item}`, server, { secret: dialogue.sealed });
  const latest = useRef(f);
  latest.current = f;
  useEffect(() => {
    const set = flushes.current;
    const flush = async () => {
      await latest.current.flush();
      return !latest.current.failing();
    };
    set.add(flush);
    return () => void set.delete(flush);
  }, [flushes]);
  return (
    <label className="dlg-field">
      <span className={hideLabel ? "sr-only" : undefined}>{label}</span>
      <textarea ref={f.ref} className="input" rows={rows} maxLength={name === "ask" || name === "agree" ? 20000 : 4000} value={f.value} onChange={(e) => f.change(e.target.value)} onBlur={() => void f.flush()} />
      {/* both texts of a change in two places: not written into the page until it is one again */}
      {f.value.includes("--- Conflict copy:") && <em className="dlg-tidy">Two versions, please tidy</em>}
    </label>
  );
}

export function Bring({ dialogue, flushes, refresh }: { dialogue: DialogueOut; flushes: Flushes; refresh: () => Promise<unknown> }) {
  const content = dialogue.content;
  const locked = dialogue.note.state === "locked";
  const suggest = useDialogueSuggest(dialogue, () => flushAll(flushes), refresh);
  return (
    <section className="card panel dlg-bring" aria-label="What I bring">
      <header className="dlg-card-head">
        <h2>What I bring</h2>
        {content && <span className="faint">{content.items.length || ""}</span>}
        {suggest.shown && <Asking suggest={suggest} what="missing" />}
      </header>
      {!content ? (
        <div className="dlg-locked">
          <Lock aria-hidden />
          <p>What you typed here is locked with its page.</p>
          <button type="button" className="btn sm" onClick={() => void ensureUnlocked("Unlock to see what you typed for this conversation").then((ok) => void (ok && refresh()))}>
            Unlock
          </button>
        </div>
      ) : (
        <>
          {locked && (
            <p className="dlg-note faint">
              <Lock size={14} aria-hidden /> The page is locked. To change what is here, remove the lock from the page first.
            </p>
          )}
          {!locked && dialogue.sealed && (
            <p className="dlg-note faint">
              <Lock size={14} aria-hidden /> Kept encrypted: its locked page is gone.{" "}
              <button type="button" className="link-btn" onClick={() => void api.unsealDialogue(dialogue.id).then(refresh, (e) => toast.error(errorText(e)))}>
                Keep it unencrypted again
              </button>
            </p>
          )}
          {suggest.shown && (
            <>
              <Answering suggest={suggest} what="missing" />
              <Missing suggest={suggest} />
              <Allowed suggest={suggest} />
            </>
          )}
          <p className="dlg-hint faint">Three to five are easier to remember.</p>
          <Items dialogue={dialogue} items={content.items} flushes={flushes} refresh={refresh} suggest={suggest} />
          {!locked && <OwnLine dialogue={dialogue} refresh={refresh} />}
          <div className="dlg-wishes">
            <Field dialogue={dialogue} name="ask" label="What I want to ask" server={content.ask} flushes={flushes} rows={2} />
            <Field dialogue={dialogue} name="agree" label="What I want to agree on" server={content.agree} flushes={flushes} rows={2} />
          </div>
        </>
      )}
    </section>
  );
}

function Items({ dialogue, items, flushes, refresh, suggest }: { dialogue: DialogueOut; items: DialogueItemOut[]; flushes: Flushes; refresh: () => Promise<unknown>; suggest: DialogueSuggest }) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 5 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }));
  // the order as it was just dropped, until the server's arrives
  const [dropped, setDropped] = useState<string[] | null>(null);
  useEffect(() => setDropped(null), [items]);
  const shown = dropped ? [...items].sort((a, b) => dropped.indexOf(a.id) - dropped.indexOf(b.id)) : items;
  const ids = shown.map((i) => i.id);

  const end = (e: DragEndEvent) => {
    if (!e.over || e.over.id === e.active.id) return;
    const next = arrayMove(ids, ids.indexOf(String(e.active.id)), ids.indexOf(String(e.over.id)));
    setDropped(next);
    void api.orderDialogue(dialogue.id, next).then(refresh, (err) => {
      setDropped(null);
      toast.error(errorText(err));
    });
  };

  const remove = async (item: DialogueItemOut, at: number) => {
    // what was just typed goes to the server first: Undo brings back all of it
    if (!(await flushAll(flushes))) return void toast.error("Not removed: what you typed is not saved yet");
    try {
      const now = (await api.dialogue(dialogue.id)).content?.items.find((i) => i.id === item.id) ?? item;
      await api.removeDialogueItem(dialogue.id, item.id);
      await refresh();
      const back = () => api.addDialogueItem(dialogue.id, { ...now, at }).then(refresh);
      toast("Line removed", { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(back) } });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  if (!items.length) return <p className="dlg-none faint">Nothing chosen yet. Take a line over from what the period holds, or write your own.</p>;
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={end}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy}>
        <ol className="dlg-items">
          {shown.map((item, at) => (
            <Row key={item.id} dialogue={dialogue} item={item} flushes={flushes} suggest={suggest} onRemove={() => void remove(item, at)} />
          ))}
        </ol>
      </SortableContext>
    </DndContext>
  );
}

function Row({ dialogue, item, flushes, onRemove, suggest }: { dialogue: DialogueOut; item: DialogueItemOut; flushes: Flushes; onRemove: () => void; suggest: DialogueSuggest }) {
  const locked = dialogue.note.state === "locked";
  const [helping, setHelping] = useState(false);
  const typed = !!(item.kind === "own" ? item.text : `${item.changed}${item.learned}${item.next}`).trim();
  const s = useSortable({ id: item.id, disabled: locked });
  return (
    <li ref={s.setNodeRef} className="dlg-item" style={{ transform: CSS.Translate.toString(s.transform), transition: s.transition, zIndex: s.isDragging ? 5 : undefined }}>
      <div className="dlg-item-head">
        {!locked && (
          <button type="button" className="btn icon sm ghost dlg-grip" ref={s.setActivatorNodeRef} {...s.attributes} {...s.listeners} aria-label={`Move: ${item.text}`} title="Drag, or press space and use the arrow keys">
            <GripVertical />
          </button>
        )}
        <div className="dlg-item-title">
          {item.kind === "own" ? <Field dialogue={dialogue} name="text" item={item.id} label="Your line" hideLabel server={item.text} flushes={flushes} /> : <span className="dlg-text">{item.text}</span>}
          <span className="faint dlg-sub">
            {item.source || FROM[item.kind]}
            {dialogue.gone.some((g) => g.head && g.item === item.id) && <span className="chip">was in the note</span>}
          </span>
        </div>
        {suggest.shown && (
          <button type="button" className="btn icon sm ghost" aria-expanded={helping} aria-label={`Suggest for: ${item.text}`} title="Suggest for this line" onClick={() => setHelping(!helping)}>
            <Sparkles />
          </button>
        )}
        {!locked && (
          <button type="button" className="btn icon sm ghost" aria-label={`Remove: ${item.text}`} title="Remove from What I bring" onClick={onRemove}>
            <Trash2 />
          </button>
        )}
      </div>
      <div className="dlg-fields">
        {suggest.shown && helping && (
          <div className="sug-bar">
            <Asking suggest={suggest} what="shorter" item={item.id} label="Say it shorter" disabled={!typed} />
            <Asking suggest={suggest} what="changed" item={item.id} label="What did it change?" />
            <Answering suggest={suggest} what="shorter" item={item.id} />
            <Answering suggest={suggest} what="changed" item={item.id} />
          </div>
        )}
        {suggest.shown && item.kind === "own" && <ShorterFor suggest={suggest} item={item} field="text" />}
        {suggest.shown && helping && <QuestionsFor suggest={suggest} item={item.id} />}
        {ITEM_FIELDS.map(([name, label]) => (
          <Fragment key={name}>
            <Field dialogue={dialogue} name={name} item={item.id} label={label} server={item[name]} flushes={flushes} />
            {suggest.shown && <ShorterFor suggest={suggest} item={item} field={name} />}
          </Fragment>
        ))}
      </div>
    </li>
  );
}

/** A line of the owner's own. Typed and not yet added, it is kept in this browser (a locked page: on the page only). */
function OwnLine({ dialogue, refresh }: { dialogue: DialogueOut; refresh: () => Promise<unknown> }) {
  const qc = useQueryClient();
  const keep = !dialogue.sealed && dialogue.note.state !== "locked";
  const [text, setText] = useState(() => heldLine(dialogue.id));
  const sending = useRef<{ text: string; id: string } | null>(null);
  // lines typed in windows that are closed now: the first fills an empty box, the others are offered
  const [left, setLeft] = useState<{ at: string; text: string }[]>([]);
  const offered = useRef(new Map<string, string>()); // a key -> the id its line is added under
  useEffect(() => {
    let gone = false;
    void leftLines(dialogue.id).then((found) => {
      if (gone) return;
      const first = found[0];
      if (first && !heldLine(dialogue.id) && keep) {
        dropLine(first.at);
        holdLine(dialogue.id, first.text, keep);
        setText(first.text);
        found = found.slice(1);
      }
      setLeft(found);
    });
    return () => void (gone = true);
  }, [dialogue.id, keep]);
  const done = (at: string) => {
    dropLine(at);
    setLeft((l) => l.filter((x) => x.at !== at));
  };
  const addLeft = async (at: string, said: string) => {
    if (!offered.current.has(at)) offered.current.set(at, randomId());
    try {
      await api.addDialogueItem(dialogue.id, { id: offered.current.get(at)!, kind: "own", text: said.trim() });
      done(at);
      await refresh();
    } catch (e) {
      toast.error(errorText(e));
    }
  };
  const change = (v: string) => {
    setText(v);
    holdLine(dialogue.id, v, keep);
  };
  const add = async () => {
    const said = text.trim();
    if (!said) return;
    // the same words again while the first answer is out: the same line
    if (sending.current?.text !== said) sending.current = { text: said, id: randomId() };
    try {
      await api.addDialogueItem(dialogue.id, { id: sending.current.id, kind: "own", text: said });
      sending.current = null;
      setText((now) => (now.trim() === said ? "" : now));
      if (heldLine(dialogue.id).trim() === said) holdLine(dialogue.id, "", keep);
      await refresh();
    } catch (e) {
      toast.error(errorText(e));
      void qc.invalidateQueries({ queryKey: ["dialogue", dialogue.id] });
    }
  };
  return (
    <form
      className="dlg-own"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <input className="input" aria-label="A line of your own" placeholder="A line of your own, then Enter" maxLength={4000} value={text} onChange={(e) => change(e.target.value)} />
      <button type="submit" className="btn sm" disabled={!text.trim()}>
        <Plus /> Add
      </button>
      {left.map((l) => (
        <div key={l.at} className="dlg-left">
          <span>
            Typed in a window that is closed now: <q>{l.text}</q>
          </span>
          <button type="button" className="btn sm" onClick={() => void addLeft(l.at, l.text)}>
            Add as a line
          </button>
          <button type="button" className="btn sm ghost" onClick={() => done(l.at)}>
            Remove
          </button>
        </div>
      ))}
    </form>
  );
}
