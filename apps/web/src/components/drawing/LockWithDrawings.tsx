/** Locking a note does not lock what was drawn for it (B-157): ask, and say what stays open. */
import { Check } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../lib/api";
import { loadGone } from "../../lib/boardGone";
import { listOutboxes } from "../../lib/boardSync";
import { errorText } from "../../lib/errors";
import { titleKey } from "../wikilink";
import { Dialog } from "../primitives";

interface Drawn {
  board_id: string;
  title: string;
}
export interface LockPlan {
  drawings: Drawn[];
  both: boolean;
  /** Boards the note only links to. */
  linked: string[];
}
type Ask = { drawings: Drawn[]; failed?: string[]; answer: (a: "both" | "note" | null) => void };

const quoted = (names: string[]) => names.map((n) => `“${n}”`).join(", ").replace(/, ([^,]*)$/, " and $1");
const stays = (what: string, names: string[], where = "") => (names.length ? `The ${what}${names.length > 1 ? "s" : ""} ${quoted(names)}${where} ${names.length > 1 ? "stay" : "stays"} open.` : "");

async function cannot(d: Drawn): Promise<string | null> {
  // text of it that only this browser holds, readable: the board's own lock refuses that too
  if (loadGone(d.board_id).length || listOutboxes(d.board_id).length) return "changes to it are still kept in this browser; open it once, then lock it";
  try {
    await api.lockBoard(d.board_id);
    return null;
  } catch (e) {
    return errorText(e);
  }
}

export function useLockTogether() {
  const [ask, setAsk] = useState<Ask | null>(null);
  const question = (drawings: Drawn[], failed?: string[]) => new Promise<"both" | "note" | null>((answer) => setAsk({ drawings, failed, answer: (a) => (setAsk(null), answer(a)) }));

  /** Before the note is locked: what was drawn for it and is still readable. Null: not now. */
  const before = async (noteId: string, body: string): Promise<LockPlan | null> => {
    const drawings = await api.noteDrawings(noteId);
    const names = [...body.replace(/\\([[\]|])/g, "$1").matchAll(/\[\[board:([^\]|#]+)/gi)].map((m) => titleKey(m[1]!));
    const boards = names.length ? await api.boards() : [];
    const drawn = new Set(drawings.map((d) => d.board_id));
    const linked = boards.filter((b) => !b.locked && !b.is_template && !drawn.has(b.id) && names.includes(titleKey(b.title))).map((b) => b.title);
    if (!drawings.length) return { drawings, both: false, linked };
    const answer = await question(drawings);
    return answer && { drawings, both: answer === "both", linked };
  };

  /** Lock what was asked for, just before the note: the words for its toast, or null to stop. */
  const lockAlong = async (plan: LockPlan): Promise<string | null> => {
    const open = plan.both ? [] : plan.drawings.map((d) => d.title);
    const locked: string[] = [];
    const failed: string[] = [];
    const copies: string[] = [];
    if (plan.both)
      for (const d of plan.drawings) {
        const readable = await api.boardCopies(d.board_id).catch(() => []);
        const why = await cannot(d);
        if (why) {
          failed.push(`“${d.title}”: ${why}`);
          open.push(d.title);
        } else {
          locked.push(d.title);
          copies.push(...readable.map((c) => c.title));
        }
      }
    if (failed.length && (await question(plan.drawings, failed)) !== "note") {
      if (locked.length) toast.warning("The note was not locked", { description: `${locked.length > 1 ? "Its drawings" : "Its drawing"} ${quoted(locked)} ${locked.length > 1 ? "are" : "is"} locked now.`, duration: 12_000 });
      return null;
    }
    return [
      locked.length ? `${locked.length > 1 ? "Its drawings" : "Its drawing"} ${quoted(locked)} ${locked.length > 1 ? "are" : "is"} locked too.` : "",
      stays("drawing", open),
      stays("board", plan.linked, " linked here"),
      copies.length ? `Readable copies remain: ${quoted(copies)}.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  };

  const one = ask?.drawings.length === 1 ? ask.drawings[0]! : null;
  const title = !ask ? "" : ask.failed ? "Lock the note anyway?" : one ? `Lock its drawing “${one.title}” too?` : "Lock its drawings too?";
  const dialog = (
    <Dialog open={!!ask} onClose={() => ask?.answer(null)} label={title} width={460}>
      {ask && (
        <div className="wg-dialog">
          <h3>{title}</h3>
          {(ask.failed || !one) && (
            <div className="wg-dialog-body">
              {ask.failed && <p>Not everything could be locked and would stay readable.</p>}
              <ul>{ask.failed ? ask.failed.map((f) => <li key={f}>{f}</li>) : ask.drawings.map((d) => <li key={d.board_id}>{d.title}</li>)}</ul>
            </div>
          )}
          <div className="wg-dialog-foot">
            <button type="button" className="btn ghost" onClick={() => ask.answer(null)}>
              Cancel
            </button>
            {ask.failed ? (
              <button type="button" className="btn primary" onClick={() => ask.answer("note")}>
                Lock the note
              </button>
            ) : (
              <>
                <button type="button" className="btn" onClick={() => ask.answer("note")}>
                  Only the note
                </button>
                <button type="button" className="btn primary" onClick={() => ask.answer("both")}>
                  <Check /> {one ? "Lock both" : "Lock all"}
                </button>
              </>
            )}
          </div>
        </div>
      )}
    </Dialog>
  );
  return { dialog, before, lockAlong };
}
