import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock } from "lucide-react";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import { api, ApiError } from "../../../lib/api";
import { bounds } from "../../../lib/board";
import { errorText } from "../../../lib/errors";
import { ensureUnlocked } from "../../../lib/lock";
import { onLockSignal } from "../../../lib/lockSignal";
import { useUi } from "../../../lib/ui-store";
import { Dialog } from "../../primitives";
import type { LoadedBoard } from "../types";
import { makeOutcome, mindMapPlan } from "./calls";
import { count } from "./model";
import { setOutcome, useOutcomeState } from "./store";
import { ownKeys } from "./TurnInto";
import { offerUndo, refresh, useOutcomes } from "./useOutcomes";
import "../../../styles/board-outcome.css";

const NEW_BOARD = "new";
const skipped = (left: Record<string, number>) =>
  [left.text ? `${count(left.text, "line")} outside headings and lists stay in the note only.` : "", left.deeper ? `${count(left.deeper, "point")} below the levels chosen stay in the note only.` : ""].join(" ").trim();

/** On a board: choose a note, look at its branches, and put them on this board. */
export function BoardMindMap({ board }: { board: LoadedBoard }) {
  const { boardId, meta, stage } = board;
  const { mindmap } = useOutcomeState(boardId);
  const { make } = useOutcomes(board);
  const close = () => setOutcome(boardId, { mindmap: false });
  return (
    <Dialog open={mindmap} onClose={close} label="Mind map of a note" width={640}>
      {mindmap && (
        <Preview
          boardLocked={!!meta.locked}
          onClose={close}
          run={async (body) => {
            const made = await make("mindmap", body, (m) => ({ title: "Mind map made", description: skipped(m.left_out) || undefined }));
            close();
            // the map is right of everything else: go there
            requestAnimationFrame(() => {
              const box = bounds(board.itemsRef.current.filter((i) => made.item_ids.includes(i.id) && i.kind !== "connector"));
              const r = stage.current?.getBoundingClientRect();
              if (!box || !r) return;
              const zoom = Math.max(0.3, Math.min(1, (r.width - 80) / box.w, (r.height - 80) / box.h));
              board.setVp({ zoom, x: Math.max(40, (r.width - box.w * zoom) / 2) - box.x * zoom, y: Math.max(40, (r.height - box.h * zoom) / 2) - box.y * zoom });
            });
          }}
        />
      )}
    </Dialog>
  );
}

/** From a note: look at its branches, choose a board, and go there. */
export function NoteMindMap({ note, onClose }: { note: { id: string; title: string } | null; onClose: () => void }) {
  return (
    <Dialog open={!!note} onClose={onClose} label="Make a mind map" width={640}>
      {note && <FromNote key={note.id} note={note} onClose={onClose} />}
    </Dialog>
  );
}

function FromNote({ note, onClose }: { note: { id: string; title: string }; onClose: () => void }) {
  const qc = useQueryClient();
  const ui = useUi();
  const [target, setTarget] = useState(NEW_BOARD);
  const { data: all = [] } = useQuery({ queryKey: ["boards"], queryFn: api.boards });
  const boards = all.filter((b) => !b.is_template);
  return (
    <Preview
      noteId={note.id}
      boardLocked={!!boards.find((b) => b.id === target)?.locked}
      onClose={onClose}
      where={
        <label className="bo-field wide">
          <span>Board</span>
          <select className="select" value={target} onChange={(e) => setTarget(e.target.value)}>
            <option value={NEW_BOARD}>A new board</option>
            {boards.map((b) => (
              <option key={b.id} value={b.id}>
                {b.title}
                {b.locked ? " (locked)" : ""}
              </option>
            ))}
          </select>
        </label>
      }
      run={async (body) => {
        if (boards.find((b) => b.id === target)?.locked && !(await ensureUnlocked("Unlock to put the mind map on that board"))) return;
        const fresh = target === NEW_BOARD ? await api.createBoard({ title: note.title }) : null;
        const boardId = fresh?.id ?? target;
        try {
          const made = await makeOutcome(boardId, "mindmap", body);
          if (made.undo) offerUndo(qc, boardId, made.undo, "Mind map made", skipped(made.left_out) || undefined);
          else toast.success("Mind map made");
          refresh(qc);
          onClose();
          ui.navigate("boards", `${boardId}~${made.item_ids[0]}`);
        } catch (e) {
          // refused: the board made for it goes again. With no answer it may hold the map, so it stays
          if (fresh && e instanceof ApiError && e.status < 500) await api.deleteBoard(fresh.id).catch(() => undefined);
          throw e;
        }
      }}
    />
  );
}

function Preview({
  noteId,
  boardLocked,
  where,
  run,
  onClose,
}: {
  noteId?: string;
  boardLocked: boolean;
  where?: React.ReactNode;
  run: (body: { note_id: string; headings_only: boolean; levels: number; allow_locked: boolean }) => Promise<void>;
  onClose: () => void;
}) {
  const [picked, setPicked] = useState(noteId ?? "");
  const [q, setQ] = useState("");
  const [headings, setHeadings] = useState(false);
  const [levels, setLevels] = useState(6);
  const [yes, setYes] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const { data: notes = [] } = useQuery({ queryKey: ["note-titles"], queryFn: api.noteTitles, enabled: !noteId });
  // not kept after the dialog closes: the note may be a locked one
  const { data: plan, error, refetch } = useQuery({
    queryKey: ["mindmap-plan", picked, headings, levels],
    queryFn: () => mindMapPlan({ note_id: picked, headings_only: headings, levels }),
    enabled: !!picked,
    retry: false,
    gcTime: 0,
    staleTime: Infinity,
  });
  const locked = !!plan?.locked;
  // The note locked, or the lock closed over a locked one: its branches leave the screen. The two signals come in any
  // order, and the plan on screen may be from before the note was locked, so "locked" alone closes it too.
  useEffect(() => onLockSignal((s) => void ((s.type === "lock-closed" ? locked : s.kind === "note" && s.id === picked) && onClose())), [locked, picked, onClose]);

  const match = q.trim().toLowerCase();
  const tooMany = !!plan && plan.count > plan.limit;
  const empty = !!plan && plan.count < 2;
  const ask = locked && !boardLocked;
  const can = !!plan && !tooMany && !empty && !busy && !(ask && !yes);

  const go = async () => {
    setBusy(true);
    setProblem(null);
    try {
      await run({ note_id: picked, headings_only: headings, levels, allow_locked: ask && yes });
    } catch (e) {
      setProblem(errorText(e));
    }
    setBusy(false);
  };

  return (
    <form
      className="bo-turn"
      onKeyDown={ownKeys}
      onSubmit={(e) => {
        e.preventDefault();
        if (can) void go();
      }}
    >
      <header>
        <h3>{noteId ? "Make a mind map" : "Mind map of a note"}</h3>
      </header>

      {!picked ? (
        <>
          <input className="input" autoFocus aria-label="Find a note" placeholder="Find a note…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => e.key === "Enter" && e.preventDefault()} />
          <ul className="bo-found" aria-label="Notes">
            {notes
              .filter((n) => n.title.toLowerCase().includes(match))
              .slice(0, 20)
              .map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => setPicked(n.id)}>
                    {n.title}
                  </button>
                </li>
              ))}
          </ul>
        </>
      ) : (
        <>
          <div className="bo-fields">
            {where}
            <label className="bo-field short">
              <span>Levels</span>
              <select className="select" value={levels} onChange={(e) => setLevels(Number(e.target.value))}>
                {[1, 2, 3, 4, 5, 6].map((n) => (
                  <option key={n} value={n}>
                    {n}
                  </option>
                ))}
              </select>
            </label>
            <label className="bo-check">
              <input type="checkbox" checked={headings} onChange={(e) => setHeadings(e.target.checked)} />
              <span>Headings only</span>
            </label>
          </div>
          {tooMany && (
            <div className="bo-locked" role="alert">
              <span>
                <strong>That is {plan.count} branches.</strong> More than {plan.limit} is no overview any more.{" "}
                {headings ? "Choose fewer levels." : "Take the headings only, or fewer levels."}
              </span>
              {!headings && (
                <button type="button" className="btn sm" onClick={() => setHeadings(true)}>
                  Headings only
                </button>
              )}
            </div>
          )}
          {empty && <p role="status">This note has no {headings ? "headings" : "headings or lists"} to make a mind map from.</p>}
          {plan && !empty && (
            <ul className="bo-list bo-tree" aria-label="Branches" tabIndex={0}>
              {plan.points.map((p, n) => (
                <li key={n} style={{ paddingLeft: `${p.depth * 1.1}rem` }}>
                  {p.text}
                  {p.shortened && <span className="faint">shortened, links to the note</span>}
                </li>
              ))}
              {plan.count > plan.points.length && <li className="faint">… and {plan.count - plan.points.length} more</li>}
            </ul>
          )}
          {plan && !empty && skipped({ text: plan.left_out, deeper: plan.too_deep }) && <p className="faint">{skipped({ text: plan.left_out, deeper: plan.too_deep })}</p>}
          <p className="faint">The note is not changed, and what you change in it later does not reach the map.</p>
        </>
      )}

      {ask && (
        <label className="bo-locked">
          <input type="checkbox" checked={yes} onChange={(e) => setYes(e.target.checked)} />
          <span>
            <strong>
              <Lock size={13} /> This note is locked and the board is not.
            </strong>{" "}
            Its words could be read and searched there without your password. Yes, copy them.
          </span>
        </label>
      )}
      {(problem || error) && (
        <div className="wg-error" role="alert">
          {problem ?? errorText(error)}
          {!problem && (
            <button type="button" className="btn sm" onClick={() => void refetch()}>
              Try again
            </button>
          )}
        </div>
      )}
      <footer>
        {!noteId && picked && (
          <button type="button" className="btn ghost bo-other" onClick={() => (setPicked(""), setProblem(null), setYes(false), setHeadings(false))}>
            Another note
          </button>
        )}
        <button type="button" className="btn ghost" onClick={onClose}>
          Cancel
        </button>
        <button type="submit" className="btn primary" disabled={!can}>
          {busy ? "Making…" : "Make the mind map"}
        </button>
      </footer>
    </form>
  );
}
