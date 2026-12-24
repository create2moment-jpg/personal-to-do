import { ArrowRight, Lock } from "lucide-react";
import { type KeyboardEvent, useState } from "react";
import { errorText } from "../../../lib/errors";
import { api, ApiError } from "../../../lib/api";
import { useProjects, useSettings } from "../../../lib/queries";
import { cx } from "../../../lib/util";
import { plainWords } from "../../../lib/boardFormat";
import { Dialog } from "../../primitives";
import type { LoadedBoard } from "../types";
import { canTurn, count, type Draft, type Kind, leftOutText, makeDraft, noteRequest, refreshDraft, type Row, tasksRequest } from "./model";
import { setOutcome, useOutcomeState } from "./store";
import { UnderField } from "./UnderField";
import { useOnScreen, useOutcomes } from "./useOutcomes";
import "../../../styles/board-outcome.css";

/** Keys pressed in here are not the board's shortcuts (Space pans, Enter edits, letters pick tools). */
export const ownKeys = (e: KeyboardEvent) => e.key !== "Escape" && e.stopPropagation();

/** In the toolbar above the selection. */
export function TurnIntoButton({ board }: { board: LoadedBoard }) {
  const { boardId, items, sel, selRef, itemsRef, refs, meta } = board;
  const { data: settings } = useSettings();
  const { saved } = useOutcomes(board);
  if (!canTurn(items, sel, refs)) return null;
  const open = async () => {
    await saved().catch(() => undefined); // not saved yet: the preview opens all the same, and saving it says so
    const fresh = makeDraft(itemsRef.current, selRef.current, refs, meta.title, settings?.default_estimate_minutes ?? 30);
    setOutcome(boardId, (s) => {
      const { [fresh.of]: before, ...kept } = s.kept;
      return { turn: before ? refreshDraft(before, fresh) : fresh, kept };
    });
  };
  return (
    <>
    <button className="btn sm ghost" aria-haspopup="dialog" title="Make tasks, a note or a project from this. You see it first, and can undo it" onKeyDown={ownKeys} onClick={() => void open()}>
      <ArrowRight /> Turn into…
    </button>
      <span className="b-sep" />
    </>
  );
}

const KINDS: [Kind, string][] = [
  ["tasks", "Tasks"],
  ["note", "A note"],
  ["project", "A project"],
];

/** The preview: everything can be changed, and nothing is made before the button at the bottom. */
export function TurnIntoDialog({ board }: { board: LoadedBoard }) {
  const { boardId } = board;
  const { turn } = useOutcomeState(boardId);
  useOnScreen(board);
  /** Escape or a click beside it: what was written waits for the same items. Cancel throws it away. */
  const close = () => setOutcome(boardId, (s) => ({ turn: null, kept: s.turn?.edited ? { ...s.kept, [s.turn.of]: s.turn } : s.kept }));
  return (
    <Dialog open={!!turn} onClose={close} label="Turn into…" width={760}>
      {turn && <Preview key={turn.of} board={board} draft={turn} />}
    </Dialog>
  );
}

function Preview({ board, draft }: { board: LoadedBoard; draft: Draft }) {
  const { boardId, meta, itemsRef, refs } = board;
  const { make } = useOutcomes(board);
  const { data: projects = [] } = useProjects();
  const [yes, setYes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const change = (patch: Partial<Draft>) => {
    setProblem(null);
    setOutcome(boardId, (s) => (s.turn ? { turn: { ...s.turn, ...patch, edited: true } } : {}));
  };
  const row = (id: string, patch: Partial<Row>) => change({ rows: draft.rows.map((r) => (r.id === id ? { ...r, ...patch } : r)) });
  const all = (patch: Partial<Row>) => change({ rows: draft.rows.map((r) => ({ ...r, ...patch })) });
  const same = (k: "day" | "time") => (draft.rows.every((r) => r[k] === draft.rows[0]![k]) ? (draft.rows[0]?.[k] ?? "") : "");
  const picked = draft.rows.filter((r) => r.on).length;
  const { kind } = draft;

  const save = async () => {
    const asked = kind === "note" ? { what: "note" as const, ...noteRequest(draft, yes) } : { what: "tasks" as const, ...tasksRequest(draft, yes) };
    if ("problem" in asked) return setProblem(asked.problem);
    setBusy(true);
    setProblem(null);
    try {
      if (asked.what === "note") await make("note", asked.body, (m) => ({ title: `Note “${m.title}” made`, description: leftOutText(m.left_out) || undefined }));
      else
        await make("tasks", asked.body, (m) => ({
          title: kind === "project" ? `Project “${draft.name.trim()}” made with ${count(m.tasks.length, "task")}` : `${count(m.tasks.length, "task")} made`,
          description: draft.under ? `On the board they are live cards now, filed under ${draft.under === "new" ? `the new ${draft.newKind} “${draft.newTitle.trim()}”` : `“${draft.parent!.path}”`}.` : "On the board they are live cards now.",
        }));
      setOutcome(boardId, { turn: null });
    } catch (e) {
      setBusy(false);
      const gone = e instanceof ApiError && e.status === 404 && draft.under === "found" && draft.parent && (await api.task(draft.parent.id).then((x) => !!x.deleted_at, () => true));
      if (gone) {
        change({ parent: null });
        setProblem("That epic or story is not there any more. Choose another. Nothing was made.");
      } else if (e instanceof ApiError && (e.status === 409 || e.status === 404)) {
        // somebody changed an item meanwhile: show its new words, keep what was written here
        await board.load({ keepView: true }).catch(() => false);
        setOutcome(boardId, (s) => (s.turn ? { turn: refreshDraft(s.turn, makeDraft(itemsRef.current, new Set(s.turn.of.split(" ")), refs, meta.title, 30)) } : {}));
        setProblem("Something on the board changed meanwhile. The list shows it as it is now; look at it once more, then save.");
      } else setProblem(errorText(e));
    }
  };

  const projectField = (
    <label className="bo-field">
      <span>Project</span>
      <select className="select" value={draft.project} onChange={(e) => change({ project: e.target.value })}>
        <option value="">No project</option>
        {projects.map((p) => (
          <option key={p.id} value={p.id}>
            {p.name}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <form
      className="bo-turn"
      onKeyDown={ownKeys}
      onSubmit={(e) => {
        e.preventDefault();
        if (!busy && !(meta.locked && !yes)) void save();
      }}
    >
      <header>
        <h3>Turn into…</h3>
        <div className="segmented" role="group" aria-label="What to make">
          {KINDS.map(([k, label]) => (
            <button key={k} type="button" aria-pressed={kind === k} disabled={k !== "note" && !draft.rows.length} title={k !== "note" && !draft.rows.length ? "Only stickies, text and shapes with words become tasks" : undefined} onClick={() => change({ kind: k })}>
              {label}
            </button>
          ))}
        </div>
      </header>

      {kind === "note" ? (
        <>
          <div className="bo-fields">
            <label className="bo-field wide">
              <span>Title</span>
              <input className="input" value={draft.title} maxLength={200} onChange={(e) => change({ title: e.target.value })} />
            </label>
            {projectField}
          </div>
          <div className="bo-list" role="group" aria-label="What goes into the note" tabIndex={0}>
            <ul className="bo-words">
              {draft.words.map((w) => (
                <li key={w.id}>{plainWords(w.text)}</li>
              ))}
            </ul>
          </div>
          <p className="faint">
            Arrows become an indented list. The board stays as it is, with a small link to the note.
            {` ${leftOutText(draft.silent)}`}
          </p>
        </>
      ) : (
        <>
          <div className="bo-fields">
            {kind === "project" ? (
              <label className="bo-field wide">
                <span>Project name</span>
                <input className="input" value={draft.name} maxLength={200} onChange={(e) => change({ name: e.target.value })} />
              </label>
            ) : (
              projectField
            )}
            <label className="bo-field">
              <span>Day for all</span>
              <input type="date" className="input" min="2000-01-01" max="2100-12-31" value={same("day")} onChange={(e) => all({ day: e.target.value })} />
            </label>
            <label className="bo-field short">
              <span>Time for all</span>
              <input className="input" data-no-voice="" placeholder="30m" value={same("time")} onChange={(e) => all({ time: e.target.value })} />
            </label>
          </div>
          <UnderField draft={draft} change={change} />
          <ul className="bo-list bo-rows" aria-label="Tasks to make">
            {draft.rows.map((r, n) => (
              <li key={r.id} className={cx(!r.on && "off")}>
                <input type="checkbox" checked={r.on} aria-label={`Make task ${n + 1}`} onChange={(e) => row(r.id, { on: e.target.checked })} />
                <input className="input bo-title" aria-label={`Title ${n + 1}`} value={r.title} maxLength={200} disabled={!r.on} title={r.words} onChange={(e) => row(r.id, { title: e.target.value })} />
                <input type="date" className="input bo-day" aria-label={`Day ${n + 1}`} min="2000-01-01" max="2100-12-31" value={r.day} disabled={!r.on} onChange={(e) => row(r.id, { day: e.target.value })} />
                <input className="input bo-time" data-no-voice="" aria-label={`Time ${n + 1}`} placeholder="No time" value={r.time} disabled={!r.on} onChange={(e) => row(r.id, { time: e.target.value })} />
              </li>
            ))}
          </ul>
          <p className="faint">Each one stays on the board as the live card of its task. All its words are kept in the task. Without a day it goes to the backlog.</p>
        </>
      )}

      {meta.locked && (
        <label className="bo-locked">
          <input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />
          <span>
            <strong>
              <Lock size={13} /> This board is locked.
            </strong>{" "}
            What you make here is not: its words can be read and searched without your password. Yes, copy them.
          </span>
        </label>
      )}
      {problem && (
        <div className="wg-error" role="alert">
          {problem}
        </div>
      )}
      <footer>
        <button type="button" className="btn ghost" onClick={() => setOutcome(boardId, { turn: null })}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={busy || (meta.locked && !yes)}>
          {busy ? "Making…" : kind === "note" ? "Make the note" : kind === "project" ? `Make the project with ${count(picked, "task")}` : `Make ${count(picked, "task")}`}
        </button>
      </footer>
    </form>
  );
}
