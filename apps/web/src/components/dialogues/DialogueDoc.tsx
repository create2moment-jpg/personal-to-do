/** One review or development dialogue (B-180): its date and period, what the period holds, and what to bring. */
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { ClipboardCopy, Trash2 } from "lucide-react";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import type { DialogueOut, DialoguePatch, HoldsLineOut } from "../../lib/api.gen";
import { KIND_NAME, type DialogueKind } from "../../lib/dialogues";
import { errorText } from "../../lib/errors";
import { heldLine, onKeptChange, resumeKept, sendDialogue, unsentFor } from "../../lib/keptFields";
import { onLockSignal } from "../../lib/lockSignal";
import { randomId } from "../../lib/noteSaver";
import { tryUndo } from "../../lib/tryUndo";
import { useUi } from "../../lib/ui-store";
import { useKeptField } from "../../lib/useKeptField";
import { friendlyDate } from "../../lib/util";
import { DateField } from "../DateField";
import { Bring, type Flushes } from "./Bring";
import { Holds } from "./Holds";
import { PageBar } from "./PageBar";
import "../../styles/dialogues.css";

export function DialogueDoc({ id }: { id: string }) {
  const ui = useUi();
  const qc = useQueryClient();
  const { data, error } = useQuery({ queryKey: ["dialogue", id], queryFn: () => api.dialogue(id), staleTime: 0, refetchOnMount: "always", retry: false });
  // locked or closed meanwhile: read again, so that nothing of it stays on screen
  useEffect(() => onLockSignal(() => void qc.invalidateQueries({ queryKey: ["dialogue", id] })), [qc, id]);
  const flushes: Flushes = useRef(new Set());
  const locked = !!data && (data.sealed || data.note.state === "locked");
  const open = !!data?.content;
  useEffect(() => {
    if (open) sendDialogue(id); // what was refused while the lock was closed
    // locked: with the lock open, what another window could not send is sent (and stored encrypted), and no copy stays
    if (locked) void resumeKept();
  }, [id, locked, open]);
  if (error && !data)
    return (
      <div className="page wg-notfound">
        <h2 style={{ margin: 0 }}>{errorText(error)}</h2>
        <button className="btn" onClick={() => ui.navigate("reviews", "dialogues")}>
          Back to Dialogues
        </button>
      </div>
    );
  if (!data) return <div className="page faint">Loading…</div>;
  return <Doc key={data.id} dialogue={data} flushes={flushes} />;
}

function Doc({ dialogue, flushes }: { dialogue: DialogueOut; flushes: Flushes }) {
  const ui = useUi();
  const qc = useQueryClient();
  const id = dialogue.id;
  const refresh = () => Promise.all([qc.invalidateQueries({ queryKey: ["dialogue", id] }), qc.invalidateQueries({ queryKey: ["dialogues"] })]);
  const { data: people = [] } = useQuery({ queryKey: ["people"], queryFn: api.people });
  const { data: reviews = [] } = useQuery({ queryKey: ["reviews", "all"], queryFn: api.reviews });
  const title = useKeptField("dialogue.title", id, dialogue.title, { required: true });
  const change = (patch: DialoguePatch) =>
    void api
      .changeDialogue(id, patch)
      .catch((e) => toast.error(errorText(e)))
      .then(refresh);

  const remove = async () => {
    await title.flush();
    try {
      const { undo_token } = await api.deleteDialogue(id);
      void qc.invalidateQueries({ queryKey: ["dialogues"] });
      ui.navigate("reviews", "dialogues");
      const back = async () => {
        await api.undoDialogue(undo_token);
        await qc.invalidateQueries({ queryKey: ["dialogues"] });
        ui.navigate("reviews", `d-${id}`);
      };
      toast("Deleted. Its page stays in your notes.", { duration: 10_000, action: { label: "Undo", onClick: () => tryUndo(back) } });
    } catch (e) {
      toast.error(errorText(e));
    }
  };

  const chosen = new Set(dialogue.content?.items.map((i) => `${i.kind}:${i.ref}`));
  const taking = useRef(new Set<string>());
  const add = async (line: HoldsLineOut) => {
    if (taking.current.has(line.key)) return; // a double click takes it once
    taking.current.add(line.key);
    try {
      await api.addDialogueItem(id, { id: randomId(), kind: line.kind, ref: line.ref });
      await refresh();
    } catch (e) {
      toast.error(errorText(e));
    } finally {
      taking.current.delete(line.key);
    }
  };
  const locked = !dialogue.content || dialogue.note.state === "locked";

  // where the two parts do not fit beside each other, one is shown, and each keeps its place
  const [part, setPart] = useState<"period" | "bring">("period");
  const places = useRef<Partial<Record<"period" | "bring", number>>>({});
  const anchor = useRef<HTMLDivElement | null>(null);
  const scroller = () => anchor.current?.closest<HTMLElement>(".editor-wrap") ?? null;
  const show = (next: typeof part) => {
    const at = scroller();
    if (next === part || !at) return;
    places.current[part] = at.scrollTop;
    setPart(next);
  };
  useLayoutEffect(() => {
    const at = scroller();
    if (!at || !anchor.current) return;
    const top = anchor.current.getBoundingClientRect().top - at.getBoundingClientRect().top + at.scrollTop;
    const kept = places.current[part];
    if (kept !== undefined) at.scrollTop = kept;
    else if (at.scrollTop > top) at.scrollTop = top;
  }, [part]);

  return (
    <div className="page dlg-doc">
      <header className="dlg-head">
        <input ref={title.ref} className="input bare page-title dlg-title" aria-label="Title" maxLength={200} value={title.value} onChange={(e) => title.change(e.target.value)} onBlur={() => void title.flush()} />
        <button type="button" className="btn icon sm ghost danger" aria-label="Delete this dialogue" title="Delete" onClick={() => void remove()}>
          <Trash2 />
        </button>
      </header>
      <div className="dlg-facts">
        <label>
          Kind
          <select className="select" value={dialogue.kind} onChange={(e) => change({ kind: e.target.value as DialogueKind })}>
            {Object.entries(KIND_NAME).map(([k, name]) => (
              <option key={k} value={k}>
                {name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Date
          <DateField label="Date" value={dialogue.day} onCommit={(v) => v && change({ day: v })} />
        </label>
        <label>
          With
          <select className="select" value={dialogue.person_id ?? ""} onChange={(e) => change({ person_id: e.target.value || null })}>
            <option value="">Nobody chosen</option>
            {dialogue.person_id && !dialogue.person && <option value={dialogue.person_id}>Someone removed from People</option>}
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </label>
        <label>
          Looking back from
          <DateField label="Looking back from" value={dialogue.period_from} onCommit={(v) => v && change({ period_from: v })} />
        </label>
        <label>
          to
          <DateField label="to" value={dialogue.period_to} onCommit={(v) => v && change({ period_to: v })} />
        </label>
        {reviews.length > 0 && (
          <label>
            Review
            <select
              className="select"
              value={dialogue.review_id ?? ""}
              onChange={(e) => {
                const r = reviews.find((x) => x.id === e.target.value);
                change(r ? { review_id: r.id, period_from: r.snapshot.start, period_to: r.snapshot.end } : { review_id: null });
              }}
            >
              <option value="">None</option>
              {reviews.map((r) => (
                <option key={r.id} value={r.id}>
                  {r.label}
                </option>
              ))}
            </select>
          </label>
        )}
      </div>
      <Unsent dialogue={dialogue} />
      <div ref={anchor} />
      <div className="dlg-switch">
        <div className="segmented" role="group" aria-label="Part">
          <button type="button" aria-pressed={part === "period"} onClick={() => show("period")}>
            The period
          </button>
          <button type="button" aria-pressed={part === "bring"} onClick={() => show("bring")}>
            What I bring{dialogue.content?.items.length ? ` · ${dialogue.content.items.length}` : ""}
          </button>
        </div>
      </div>
      <div className="dlg-parts" data-part={part}>
        {dialogue.before && <Before before={dialogue.before} />}
        <div className="dlg-columns">
          <Holds dialogue={dialogue} choosing={{ chosen, add: locked ? null : (l) => void add(l) }} />
          <div className="dlg-right">
            <Bring dialogue={dialogue} flushes={flushes} refresh={refresh} />
            {dialogue.older > 0 && (
              <p className="dlg-older faint">{dialogue.older === 1 ? "1 older wording is" : `${dialogue.older} older wordings are`} still on the page.</p>
            )}
            <TakenOut dialogue={dialogue} refresh={refresh} />
          </div>
        </div>
      </div>
      <PageBar dialogue={dialogue} flushes={flushes} />
    </div>
  );
}

const UNSENT_NAME: Record<string, string> = { ask: "What I want to ask", agree: "What I want to agree on", changed: "What it changed", learned: "What I learned", next: "What I want next", text: "Your line" };

/** Typed here, and the page was locked before it could be saved: it stays in a field, to be copied. */
function Unsent({ dialogue }: { dialogue: DialogueOut }) {
  const [, again] = useReducer((n: number) => n + 1, 0);
  useEffect(() => onKeptChange(again), []);
  useEffect(() => again(), [dialogue]); // after the fields that were on screen have gone
  const lockedPage = dialogue.note.state === "locked";
  const line = lockedPage || !dialogue.content ? heldLine(dialogue.id) : "";
  const fields = dialogue.content ? [] : unsentFor(dialogue.id);
  const list = [...fields, ...(line ? [{ at: "line", name: "text", text: line }] : [])];
  if (!list.length) return null;
  const copy = (text: string) => void navigator.clipboard.writeText(text).then(() => toast.success("Copied"), () => toast.error("Could not copy"));
  return (
    <section className="card panel dlg-unsent" aria-label="Not saved">
      {list.map((f) => (
        <div key={f.at}>
          <label className="dlg-field">
            <span>{UNSENT_NAME[f.name]}</span>
            <textarea className="input" readOnly rows={1} value={f.text} />
          </label>
          <p>
            <span role="status">Not saved: this page is locked</span>
            <button type="button" className="btn sm" onClick={() => copy(f.text)}>
              <ClipboardCopy /> Copy
            </button>
          </p>
        </div>
      ))}
    </section>
  );
}

/** What was in the page and was removed or reworded there: written again only when chosen. */
function TakenOut({ dialogue, refresh }: { dialogue: DialogueOut; refresh: () => Promise<unknown> }) {
  if (!dialogue.gone.length) return null;
  const choose = (line: string, on: boolean) => void api.dialogueAgain(dialogue.id, { line, on }).then(refresh, (e) => toast.error(errorText(e)));
  return (
    <section className="card panel dlg-gone" aria-label="Was in the note">
      <header className="dlg-card-head">
        <h2>Was in the note</h2>
      </header>
      <p className="dlg-hint faint">You removed or reworded these on the page, so they are not written again. Tick one to put it in once more.</p>
      <ul className="dlg-lines">
        {dialogue.gone.map((g) => (
          <li key={g.id}>
            <label className="dlg-again">
              <input type="checkbox" checked={g.again} onChange={(e) => choose(g.id, e.target.checked)} />
              <span className="dlg-text">{g.text}</span>
            </label>
          </li>
        ))}
      </ul>
    </section>
  );
}

function Before({ before }: { before: NonNullable<DialogueOut["before"]> }) {
  const ui = useUi();
  const note = before.note;
  return (
    <section className="card panel dlg-before" aria-label="Agreed last time">
      <header className="dlg-card-head">
        <h2>Agreed last time</h2>
        <span className="faint">
          {before.title}, {friendlyDate(before.day)}
        </span>
        {(note.state === "live" || note.state === "locked") && (
          <button type="button" className="btn sm ghost" onClick={() => ui.navigate("notes", note.id!)}>
            Open the page
          </button>
        )}
      </header>
      {before.agreements.length ? (
        <ul className="dlg-agreed">
          {before.agreements.map((a, i) => (
            <li key={`${i}:${a.text}`}>
              <span className="dlg-text">{a.text}</span>
              <span className={a.state.endsWith("done") ? "chip green" : "chip"}>{a.state}</span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="faint">
          {note.state === "locked" ? "That page is locked: open it to read what was agreed." : note.state === "trash" ? "That page is in the trash." : note.state === "none" ? "No page was made for it." : "No checklist lines on that page: what was agreed is written there as checklist lines."}
        </p>
      )}
    </section>
  );
}
